import test from 'node:test'
import assert from 'node:assert/strict'
import { WebSocket } from 'ws'
import { once } from 'node:events'
import { createApp } from '../server.js'

const settings={filename:':memory:',codeA:'00aBoss',codeB:'B0079ekG1'}
async function service(t,options) {
  const server=createApp({...settings,...options})
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>new Promise(resolve=>server.close(resolve)))
  const request=async (path,cookie='',body=null,headers={})=>{
    const response=await fetch('http://127.0.0.1:'+server.address().port+'/api/'+path,{
      method:body?'POST':'GET',headers:{cookie,'X-DF3':'1','Content-Type':'application/json',...headers},
      body:body?JSON.stringify(body):undefined
    })
    return {status:response.status,cookie:response.headers.get('set-cookie')?.split(';')[0],
      headers:response.headers,body:response.status===304?null:await response.json()}
  }
  request.url='http://127.0.0.1:'+server.address().port
  return request
}
test('两组编号必须非空、不同且只含英数字符',()=>{
  for (const codeA of ['',settings.codeB,' 1','汉字','A-1']) assert.throws(()=>createApp({...settings,codeA}))
})
test('拒绝未登录、错误编号、未携带站内请求头及高频尝试',async t=>{
  const request=await service(t)
  for (const path of ['current','history','audit/1','session','round','payout']) {
    assert.equal((await request(path,'',['round','payout'].includes(path)?{}:null)).status,401)
  }
  assert.equal((await request('login','',{code:settings.codeA},{'X-DF3':'0'})).status,403)
  for (const code of ['1','2','aBoss','00aboss','07','',null,{}])
    assert.equal((await request('login','',{code})).status,401)
  assert.equal((await request('login','',{code:settings.codeA})).status,429)
})
test('一个主控、两个独立派奖会话，同步数据、权限隔离、重复提交和退出登录',async t=>{
  const request=await service(t)
  async function login(code,role) {
    const r=await request('login','',{code})
    assert.equal(r.status,200)
    assert.equal(r.body.role,role)
    assert.ok(r.body.until>Date.now())
    assert.match(r.headers.get('set-cookie'),/HttpOnly; SameSite=Strict; Max-Age=\d+; Secure/)
    return r.cookie
  }
  const a=await login(settings.codeA,'A')
  const b=await login(settings.codeB,'B')
  const c=await login(settings.codeB,'B')
  assert.notEqual(b,c)
  for (const token of [b,c]) {
    assert.equal((await request('current',token)).status,403)
    for (const action of ['start','save','undo','undo-all','resume','review','lock','draw'])
      assert.equal((await request('round',token,{action,cursor:'0'})).status,403)
    assert.equal((await request('payout',token,{paid:false})).status,403)
    assert.equal((await request('stats',token)).status,403)
    assert.equal((await request('check',token)).status,403)
    const list=await request('history?stats=1',token)
    assert.ok(!('stats' in list.body) && !('roundCount' in list.body))
  }
  const poll=(token,tag)=>request('history',token,null,{'If-None-Match':tag})
  const first=(await request('history',b)).headers.get('etag')
  const start=()=>request('round',a,{action:'start',cursor:'0'})
  const tries=await Promise.all([start(),start()])
  assert.deepEqual(tries.map(r=>r.status).sort(),[200,409])
  let cursor=tries.find(r=>r.status===200).body.cursor
  async function act(action,params={}) {
    const response=await request('round',a,{action,cursor,...params})
    assert.equal(response.status,200)
    cursor=response.body.cursor
    const tag=response.headers.get('etag')
    assert.ok(tag)
    assert.equal((await request('current',a,null,{'If-None-Match':tag})).status,304)
  }
  await act('save',{player:'7',position:'17'})
  await act('review')
  await act('lock')
  assert.equal((await poll(b,first)).status,304)
  assert.deepEqual((await request('history?player=007',c)).body.rounds,[])
  await act('draw',{outcome:'17'})
  const r=await poll(c,first)
  const bet=r.body.rounds[0].bets[0]
  assert.equal(bet.points,36)
  const entries=[{id:bet.id,version:bet.version}]
  const batch={entries,player:'007',day:r.body.today,today:true,paid:true,requestId:'a'.repeat(32)}
  const mark=token=>request('payout',token,batch)
  const marks=await Promise.all([mark(b),mark(c)])
  assert.deepEqual(marks.map(r=>r.status).sort(),[200,409])
  for (const token of [b,c]) {
    const next=await poll(token,r.headers.get('etag'))
    assert.equal(next.status,200)
    assert.equal((await request('stats',a)).body.stats.issued,36)
    const receipt=await request('payout?requestId='+batch.requestId,token)
    if (marks[token===b?0:1].status===200) assert.equal(receipt.body.total,36)
    else assert.equal(receipt.body,null)
    assert.equal(next.body.rounds[0].bets[0].paid,1)
    const logs=await request('audit/'+bet.id,token)
    assert.equal(logs.body.length,1)
    assert.equal(logs.body[0].role,'B')
    const cancel={...batch,requestId:'b'.repeat(32),entries:[{id:bet.id,version:1}],paid:false,confirmed:true}
    assert.equal((await request('payout',token,cancel)).status,403)
  }
  const cancel={...batch,requestId:'b'.repeat(32),entries:[{id:bet.id,version:1}],paid:false,confirmed:true}
  assert.equal((await request('payout',a,cancel)).status,200)
  const again={...batch,entries:[{id:bet.id,version:2}],requestId:'c'.repeat(32)}
  const race=await Promise.all([a,b].map(token=>request('payout',token,again)))
  assert.deepEqual(race.map(r=>r.status).sort(),[200,409])
  assert.deepEqual((await request('check',a)).body,[])
  assert.equal((await request('logout',b,{})).status,200)
  assert.equal((await request('history',b)).status,401)
  assert.equal((await request('history',c)).status,200)
})
test('历史今天按服务器 UTC+8 自动跨日，重置日期不丢失往期记录',async t=>{
  let now=Date.parse('2026-12-26T23:58:00+08:00')
  const request=await service(t,{clock:()=>now})
  const a=(await request('login','',{code:settings.codeA})).cookie
  const b=(await request('login','',{code:settings.codeB})).cookie
  let cursor='0'
  async function round(){
    for(const action of ['start','save','review','lock','draw']){
      const r=await request('round',a,{action,cursor,player:'7',position:'17',outcome:'17'})
      assert.equal(r.status,200)
      cursor=r.body.cursor
    }
  }
  await round()
  const initial=await request('history?day=today',b)
  assert.equal(initial.body.today,'2026-12-26')
  assert.equal(initial.body.rounds.length,1)
  const headers={'If-None-Match':initial.headers.get('etag')}
  assert.equal((await request('history?day=today',b,null,headers)).status,304)
  now+=120000
  const next=await request('history?day=today',b,null,headers)
  assert.equal(next.status,200)
  assert.equal(next.body.today,'2026-12-27')
  assert.deepEqual(next.body.rounds,[])
  await round()
  assert.equal((await request('history?day=today',b)).body.rounds[0].day,'2026-12-27')
  assert.equal((await request('stats?start=2026-12-26&end=2026-12-26',a)).body.stats.rounds,1)
  assert.equal((await request('stats?start=2026-12-26&end=2026-12-27',a)).body.stats.rounds,2)
  assert.equal((await request('stats?start=2026-12-27&end=2026-12-26',a)).status,400)
  assert.equal((await request('stats?start=2026-02-30&end=2026-12-27',a)).status,400)
  const prior=initial.body.rounds[0].bets[0]
  const today=(await request('history?day=today&player=007',b)).body.pending
  assert.equal(today.length,1)
  const payout={player:'007',day:'2026-12-26',today:true,paid:true,entries:[prior],requestId:'1'.repeat(32)}
  assert.equal((await request('payout',b,payout)).status,409)
  payout.today=false
  assert.equal((await request('payout',b,{...payout,entries:[prior,...today]})).status,409)
  assert.equal((await request('payout',b,payout)).status,200)
  assert.equal((await request('stats?start=today',a)).body.stats.issued,0)
})
test('Nginx 模式下按来源限制登录，其他地址仍可登录',async t=>{
  const request=await service(t,{trustProxy:true})
  const first={'X-Real-IP':'192.0.2.1'}
  for(let i=0;i<8;i++) assert.equal((await request('login','',{code:'wrong'},first)).status,401)
  assert.equal((await request('login','',{code:settings.codeA},first)).status,429)
  assert.equal((await request('login','',{code:settings.codeA},{'X-Real-IP':'192.0.2.2'})).status,200)
})

test('实时通知仅限同源有效会话，查询设备只收到开奖与派奖事件，退出后断开',async t=>{
  const req=await service(t,{secure:false})
  const a=(await req('login','',{code:settings.codeA})).cookie
  const b=(await req('login','',{code:settings.codeB})).cookie
  const connect=(cookie,origin=req.url)=>new WebSocket(req.url.replace('http','ws')+'/ws',{origin,headers:{cookie}})
  for (const [cookie,origin] of [['',req.url],[a,'http://other.example']]) {
    const denied=connect(cookie,origin)
    const [err]=await once(denied,'error')
    assert.match(err.message,/403/)
  }
  const socket=connect(b)
  t.after(()=>socket.terminate())
  await once(socket,'open')
  const messages=[]
  socket.on('message',data=>messages.push(String(data)))
  let cursor='0',draw
  for (const action of ['start','save','review','lock','draw']) {
    draw=(await req('round',a,{action,cursor,player:'7',position:'0',outcome:'0'})).body
    cursor=draw.cursor
  }
  const bet=(await req('history?day=today&player=7',b)).body.pending[0]
  const mark=await req('payout',b,{requestId:'0'.repeat(32),player:'007',day:draw.today,today:true,entries:[bet],paid:true})
  assert.equal(mark.status,200)
  const closing=once(socket,'close')
  await req('logout',b,{})
  assert.equal((await closing)[0],4001)
  assert.deepEqual(messages,['draw','payout'])
})

test('共用 HTTPS 网关保留 21425 和 DF3 会话，拒绝其他端口的 Origin',async t=>{
  const req=await service(t,{secure:true,trustProxy:true})
  const {cookie}=await req('login','',{code:settings.codeB})
  const host='192.0.2.10:21425'
  // 模拟共享网关到 Node 的 HTTP 内网转发，外部浏览器使用 HTTPS。
  const connect=origin=>new WebSocket(req.url.replace('http','ws')+'/ws',{origin,headers:{host,cookie}})
  for (const origin of ['https://192.0.2.10','https://192.0.2.10:21426','http://'+host]) {
    const [err]=await once(connect(origin),'error')
    assert.match(err.message,/403/)
  }
  const socket=connect('https://'+host)
  t.after(()=>socket.terminate())
  await once(socket,'open')
  socket.close()
  await once(socket,'close')
})

test('登录到期后不可继续查询或标记',async t=>{
  t.mock.timers.enable({apis:['Date'],now:Date.now()})
  const req=await service(t)
  const {cookie,body}=await req('login','',{code:settings.codeB})
  assert.equal(body.until-Date.now(),12*3600*1000)
  t.mock.timers.setTime(body.until)
  assert.equal((await req('history',cookie)).status,401)
  assert.equal((await req('payout',cookie,{paid:true})).status,401)
})
