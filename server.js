import { createServer } from 'node:http'
import { randomBytes, timingSafeEqual, createHash } from 'node:crypto'
import { WebSocketServer, WebSocket } from 'ws'
import { readFileSync, statfsSync } from 'node:fs'
import { isIP } from 'node:net'
import { pathToFileURL } from 'node:url'
import { Problem, Store, localDay } from './store.js'
import { parsePoll } from './protocol.js'

const tokenOf = req => req.headers.cookie?.match(/(?:^|;\s*)df3_session=([a-f0-9]{64})(?:;|$)/)?.[1]
const digest = value => createHash('sha256').update(value).digest()
const validCode = value => typeof value==='string' && /^[A-Za-z0-9]+$/.test(value)
const types = {html:'text/html',css:'text/css',js:'text/javascript',svg:'image/svg+xml',jpg:'image/jpeg'}
const assets = new Map()
for (const file of ['index.html','styles.css','app.js','history.js','delivery.js','rules.js','board.js','icons.svg','brand.svg','winter.jpg','ui.js']) {
  const bytes = readFileSync(new URL('./public/'+file,import.meta.url))
  assets.set(file==='index.html'?'/':'/'+file,{bytes,type:types[file.split('.').pop()]})
}
const send = (res,status,obj) => {
  res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'})
  res.end(JSON.stringify(obj))
}
async function body(req,poll=false) {
  const json=req.headers['content-type']?.split(';')[0].trim().toLowerCase()==='application/json'
  if (poll && !json) throw new Problem('application/json required',415)
  if (!poll && (req.headers['x-df3']!=='1' || !json))
    throw new Problem('请从本站提交操作',403)
  if (req.headers['sec-fetch-site']==='cross-site') throw new Problem('禁止跨站操作',403)
  const chunks = []
  let length = 0
  for await (const buf of req) {
    length+=buf.length
    if (length>131072) throw new Problem('提交内容过大',413)
    chunks.push(buf)
  }
  const bytes=Buffer.concat(chunks)
  if (poll) return parsePoll(bytes)
  let data
  try { data = JSON.parse(bytes) } catch {}
  if (!data || typeof data!=='object' || Array.isArray(data)) throw new Problem('请求格式无效')
  return data
}

export function createApp({codeA,codeB,filename,rewardsKey='',secure=true,trustProxy=false,clock=Date.now}) {
  if (!validCode(codeA) || !validCode(codeB) || codeA===codeB)
    throw new Error('请在服务器设置两组不同的英数字符编号 STAFF_A_CODE 和 STAFF_B_CODE')
  const credentials = [digest(codeA),digest(codeB)]
  if (rewardsKey && (!/^[a-zA-Z0-9_-]{32,128}$/.test(rewardsKey) || [codeA,codeB].includes(rewardsKey)))
    throw new Error('DF3_REWARDS_KEY 应为独立的 32 至 128 位随机字母、数字、下划线或连字符')
  const serviceKey=rewardsKey && digest(rewardsKey)
  const store = new Store(filename,clock)
  const sessions = new Map()
  const attempts = new Map()
  const lifetime = 12*3600
  const cookie = (token,ttl) => `df3_session=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${ttl}${secure?'; Secure':''}`
  // 只推送变动类型。实际数据仍由已鉴权的 HTTP 接口按当前筛选条件返回。
  const sockets=new WebSocketServer({noServer:true,maxPayload:128})
  function notify(topic) {
    for (const ws of sockets.clients) {
      if (ws.session.until<=Date.now()) ws.close(4001)
      else if (ws.readyState===WebSocket.OPEN && (topic!=='round' || ws.session.role==='A'))
        ws.send(topic)
    }
  }
  function revoke(token) {
    const session=sessions.get(token)
    if (!session) return
    sessions.delete(token)
    for (const ws of sockets.clients) if (ws.session===session) ws.close(4001)
  }
  // 换日也要通知：即使尚未开奖，所有设备都应切换到新的 UTC+8 日期。
  let day=localDay(clock())
  const midnight=setInterval(()=>{
    const next=localDay(clock())
    if (next!==day) { day=next; notify('day') }
  },1000).unref()
  const cleanup = setInterval(() => {
    const now=Date.now()
    for (const [k,v] of attempts) if (v.until<=now) attempts.delete(k)
    for (const [k,v] of sessions) if (v.until<=now) revoke(k)
    for (const ws of sockets.clients) {
      if (!ws.alive) ws.terminate()
      else { ws.alive=false; ws.ping() }
    }
  },20000).unref()
  const server = createServer(async (req,res) => {
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'")
    res.setHeader('X-Content-Type-Options','nosniff')
    res.setHeader('Referrer-Policy','no-referrer')
    res.setHeader('Cache-Control','no-store')
    res.setHeader('Permissions-Policy','camera=(), microphone=(), geolocation=()')
    try {
      const url = new URL(req.url,'http://localhost')
      const path = url.pathname
      const get = req.method==='GET'
      const post = req.method==='POST'
      const asset = get && assets.get(path)
      if (asset) {
        if (asset.type.startsWith('image/')) res.setHeader('Cache-Control','public, max-age=86400')
        res.writeHead(200,{'Content-Type':asset.type})
        return res.end(asset.bytes)
      }
      if (get && path==='/health') {
        store.sql('SELECT id FROM rounds ORDER BY id DESC LIMIT 1').get()
        const ok=filename===':memory:' || statfsSync(filename).bavail>0
        return send(res,ok?200:503,{ok})
      }
      // 服务凭据只能领取及确认，不能作为工作人员会话。网页会话同样不能代替服务凭据。
      if (path==='/api/v1/rewards/poll') {
        if (!post) throw new Problem('POST required',405)
        if (!serviceKey) throw new Problem('poll_disabled',403)
        if (!timingSafeEqual(serviceKey,digest(req.headers['x-roulette-key']||''))) throw new Problem('unauthorized',401)
        const result=store.rewards.poll(await body(req,true))
        if (result.changed) notify('payout')
        return send(res,result.status,result.body)
      }
      const token = tokenOf(req)
      const data = post ? await body(req) : null
      const now = Date.now()
      if (post && path==='/api/login') {
        const remote = req.headers['x-real-ip']
        const ip = trustProxy && typeof remote==='string' && isIP(remote) ? remote : req.socket.remoteAddress
        let failure = attempts.get(ip)
        if (!failure || failure.until<=now) failure = {count:0,until:now+60000}
        if (failure.count>=8) {
          res.setHeader('Retry-After',String(Math.ceil((failure.until-now)/1000)))
          throw new Problem('尝试次数过多，请稍后再试',429)
        }
        const candidate = digest(validCode(data.code) ? data.code : '')
        const a = timingSafeEqual(credentials[0],candidate)
        const b = timingSafeEqual(credentials[1],candidate)
        if (!a && !b) {
          failure.count++
          attempts.set(ip,failure)
          throw new Problem('工作人员编号无效',401)
        }
        revoke(token)
        const key = randomBytes(32).toString('hex')
        const role = a?'A':'B'
        const until=now+lifetime*1000
        sessions.set(key,{role,until})
        res.setHeader('Set-Cookie',cookie(key,lifetime))
        return send(res,200,{role,until})
      }
      if (post && path==='/api/logout') {
        revoke(token)
        res.setHeader('Set-Cookie',cookie('',0))
        return send(res,200,{})
      }
      const session = sessions.get(token)
      if (!session || session.until<=now) throw new Problem('请重新登录',401)
      const {role} = session
      if (get && path==='/api/session') return send(res,200,{role,until:session.until})
      const sync = (version,read) => {
        const etag = '"' + version + '"'
        res.setHeader('ETag',etag)
        if (get && req.headers['if-none-match']?.replace(/^W\//,'')===etag) { res.writeHead(304); return res.end() }
        send(res,200,read())
      }
      const params=Object.fromEntries(url.searchParams)
      const queryTag=()=>store.historyTag()+'-'+digest(url.search).toString('hex').slice(0,16)
      if (get && path==='/api/history') return sync('h'+queryTag(),()=>store.history(params))
      if (get && /^\/api\/audit\/\d+$/.test(path)) return send(res,200,store.audit(Number(path.split('/').pop())))
      // 请求标识仅用于本站断线核对，按登录会话隔离。角色始终来自服务端会话。
      if (path==='/api/payout' && (post || get)) {
        if (post && role!=='A' && data.paid!==true) throw new Problem('无权取消派发标记',403)
        const id=post?data.requestId:params.requestId
        if (typeof id!=='string' || !/^[0-9a-f]{32}$/.test(id)) throw new Problem('请求标识无效')
        const batch=digest(token+id).toString('hex')
        const prior=store.receipt(batch)
        if (get) return send(res,200,prior)
        if (prior) throw new Problem('请求已处理，请核对记录',409)
        if (!/^\d{3}$/.test(data.player) || typeof data.day!=='string' || typeof data.today!=='boolean')
          throw new Problem('请核对玩家及开奖日期')
        const result=store.payout({modeVersion:0,...data},batch,role)
        notify('payout')
        return send(res,200,result)
      }
      if (role!=='A') throw new Problem('当前权限无法执行此操作',403)
      if (post && path==='/api/rewards') {
        store.rewards.manage(data,!!serviceKey)
        notify('payout')
        return send(res,200,{})
      }
      if (get && path==='/api/stats') return sync(['s',queryTag(),store.rewards.lastPoll,store.rewards.online,!!serviceKey].join('-'),()=>({
        today:localDay(clock()),stats:store.stats(params),rewards:store.rewards.status(!!serviceKey,Number(params.jobs||1))
      }))
      if (get && path==='/api/check') return send(res,200,store.reconcile())
      if (get && path==='/api/current') return sync('r'+store.currentTag(),()=>store.current())
      if (post && path==='/api/round') {
        const state=store.operate(data)
        notify(data.action==='draw'?'draw':'round')
        return sync('r'+state.cursor+'-'+state.today,()=>state)
      }
      throw new Problem('找不到该接口',404)
    } catch (error) {
      if (error instanceof Problem) return send(res,error.status,{error:error.message})
      console.error('服务异常',error.code ?? error.name)
      send(res,500,{error:'服务器暂时不可用，请刷新核对记录'})
    }
  })
  server.on('upgrade',(req,socket,head)=>{
    const origin=(secure?'https://':'http://')+req.headers.host
    const session=sessions.get(tokenOf(req))
    if (req.url!=='/ws' || req.headers.origin!==origin || !session || session.until<=Date.now())
      return socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
    sockets.handleUpgrade(req,socket,head,ws=>{
      ws.session=session
      ws.alive=true
      ws.on('pong',()=>{ws.alive=true})
      ws.on('message',()=>ws.close(1008))
      ws.on('error',()=>ws.terminate())
    })
  })
  server.stop=()=>{
    for (const ws of sockets.clients) ws.terminate()
    server.close()
  }
  server.on('close',()=>{clearInterval(midnight); clearInterval(cleanup); sockets.close(); store.close()})
  return server
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  const env = process.env
  process.umask(0o077)
  const server = createApp({
    codeA:env.STAFF_A_CODE,codeB:env.STAFF_B_CODE,filename:env.DB_PATH || './data/df3.sqlite',
    secure:env.COOKIE_SECURE!=='false',trustProxy:env.TRUST_PROXY==='true',rewardsKey:env.DF3_REWARDS_KEY
  })
  server.listen(Number(env.PORT || 3000),env.HOST || '127.0.0.1',()=>{
    console.log('DF3 服务已启动，端口 ' + server.address().port)
  })
  for (const signal of ['SIGINT','SIGTERM']) process.on(signal,server.stop)
}
