import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {Store} from '../store.js'
import {parsePoll} from '../protocol.js'
import {runRewards} from '../docs/rewards/client.mjs'

const first='20261226-1'
const idle={round:null}
const sample=[['007','17'],['123','17-18'],['456','16-17-19-20']]
const request=body=>parsePoll(Buffer.from(JSON.stringify(body)))
function setup(t,{disk=false,manual=false}={}) {
  let now=Date.parse('2026-12-26T15:59:00Z')
  const dir=disk?mkdtempSync(join(tmpdir(),'df3-rewards-')):null
  const file=dir?join(dir,'data.sqlite'):':memory:'
  let db=new Store(file,()=>now)
  t.after(()=>{db.close();if (dir) rmSync(dir,{recursive:true,force:true})})
  const act=(action,data={})=>db.operate({action,cursor:db.current().cursor,...data})
  const draw=(bets=[sample[0]],outcome='17')=>{
    act('start')
    for (const [player,position] of bets) act('save',{player,position})
    act('review')
    act('lock')
    return act('draw',{outcome}).round
  }
  const manage=(action,job)=>db.rewards.manage({action,modeVersion:db.rewards.control().version,
    confirmed:true,id:job?.id,version:job?.version},true)
  if (!manual) manage('auto')
  return {get db(){return db},draw,manage,
    restart(){db.close(); db=new Store(file,()=>now)},
    advance(seconds){now+=seconds*1000},
    status:()=>db.rewards.status(true),
    poll(body={},expected=200) {
      const result=db.rewards.poll(request(body))
      assert.equal(result.status,expected)
      return result.body
    }}
}

test('升级时只为未交付任务换号，已交付未确认的旧流水号暂停重试，历史仍可对账',t=>{
  const s=setup(t,{disk:true})
  // 模拟旧版已创建三笔任务，其中一笔已到账、一笔在途、一笔尚未领取。
  const oldDraw=bets=>{
    s.draw(bets)
    s.db.db.exec("UPDATE reward_jobs SET ref=replace(ref,'roulette-','DF3-') WHERE state='queued'")
  }
  oldDraw(sample.slice(0,2))
  const old=s.poll()
  assert.deepEqual(s.poll({round:first,ack:{'007':36}}),idle)
  oldDraw([sample[2]])
  s.restart()
  s.advance(60)
  const pending=s.status()
  assert.equal(pending.counts.review,1)
  assert.equal(pending.jobs[0].ref,old.rewards[1].ref)
  assert.equal(pending.jobs[0].reason,'legacy_ref')
  assert.equal(s.db.sql('SELECT batch FROM payouts').get().batch,old.rewards[0].ref)
  const next=s.poll()
  assert.deepEqual(next.rewards,[{player:'456',points:9,ref:'roulette-20261226-2-456'}])
  s.poll({round:next.round,ack:{'456':9}})
  s.restart()
  assert.deepEqual(s.poll(),idle)
  assert.equal(s.status().events.filter(e=>e.action==='legacy_ref').length,1)
  s.manage('verified',s.status().jobs[0])
  assert.equal(s.db.stats().issued,63)
  assert.deepEqual(s.db.reconcile(),[])
})

test('整局与任务原子提交，确认和领取下一批也原子提交',t=>{
  const {db,draw,poll}=setup(t)
  db.db.exec(`CREATE TRIGGER reject_job BEFORE INSERT ON reward_jobs BEGIN SELECT RAISE(ABORT,'test'); END;`)
  assert.throws(()=>draw(),/test/)
  assert.equal(db.current().round.stage,'locked')
  assert.equal(db.current().bets[0].points,null)
  assert.equal(db.stats().rounds,0)
  db.db.exec('DROP TRIGGER reject_job')
  db.operate({action:'draw',outcome:'17',cursor:db.current().cursor})
  draw()
  poll()
  db.db.exec(`CREATE TRIGGER reject_send BEFORE UPDATE ON reward_jobs WHEN NEW.state='sent'
    BEGIN SELECT RAISE(ABORT,'test'); END;`)
  const ack={round:first,ack:{'007':36}}
  assert.throws(()=>poll(ack),/test/)
  assert.equal(db.stats().issued,0)
  assert.deepEqual(db.audit(1),[])
  db.db.exec('DROP TRIGGER reject_send')
  assert.equal(poll(ack).round,'20261226-2')
  assert.equal(db.stats().issued,36)
})

test('部分确认、回包遗失、下一局不阻塞、重启后按原流水号重试',t=>{
  const s=setup(t,{disk:true})
  s.draw(sample)
  s.draw([['789','black']])
  const original=s.poll()
  assert.deepEqual(original,{round:first,rewards:[
    {player:'007',points:36,ref:'roulette-20261226-1-007'},
    {player:'123',points:18,ref:'roulette-20261226-1-123'},
    {player:'456',points:9,ref:'roulette-20261226-1-456'}
  ]})
  const part={round:first,ack:{'123':18,'456':9}}
  const lost=s.poll(part)
  assert.equal(lost.round,'20261226-2')
  assert.deepEqual(s.poll(part),idle)
  assert.equal(s.db.audit(2).length,1)
  assert.equal(s.db.stats().issued,27)
  s.restart()
  assert.equal(s.status().mode,'auto')
  s.advance(9)
  assert.deepEqual(s.poll(),idle)
  s.advance(1)
  assert.deepEqual(s.poll(),{round:first,rewards:[original.rewards[0]]})
  assert.deepEqual(s.poll(),lost)
  s.poll({round:lost.round,ack:{'789':2}})
  assert.equal(s.db.stats().issued,29)
  for(const wait of [30,60,60]) {
    s.advance(wait-1)
    assert.deepEqual(s.poll(),idle)
    s.advance(1)
    assert.equal(s.poll().rewards[0].ref,original.rewards[0].ref)
  }
  const ack={round:first,ack:{'007':36}}
  assert.deepEqual(s.poll(ack),idle)
  assert.deepEqual(s.poll(ack),idle)
  s.poll({round:first,ack:{},review:['007']})
  assert.equal(s.db.stats().issued,65)
  assert.equal(s.db.audit(1).length,1)
  assert.deepEqual(s.db.reconcile(),[])
  s.advance(3600)
  assert.deepEqual(s.poll(),idle)
})

test('冲突整份不结清，单独锁定异常，保留后续证据，主控逐笔核实',t=>{
  const {db,draw,poll,status,manage}=setup(t)
  draw(sample)
  assert.deepEqual(poll({round:first,ack:{'007':36}},409),{error:'report_conflict'})
  poll()
  draw()
  const bad={round:first,ack:{'007':18,'123':36,'456':9}}
  assert.deepEqual(poll(bad,409),{error:'report_conflict',players:['123','007']})
  assert.equal(db.stats().issued,0)
  assert.equal(status().counts.review,2)
  assert.equal(poll({round:first,ack:{'456':9}}).round,'20261226-2')
  assert.equal(db.stats().issued,9)
  const job=status().jobs.find(j=>j.ref==='roulette-20261226-1-007')
  assert.equal(job.reported,18)
  poll({round:first,ack:{'007':36}},409)
  assert.equal(status().events[0].points,36)
  assert.throws(()=>manage('release',job),/变化/)
  manage('verified',status().jobs.find(j=>j.id===job.id))
  assert.equal(db.audit(1)[0].method,'verified')
  poll({round:first,ack:{'007':36}})
  assert.equal(db.stats().issued,45)
  assert.equal(db.audit(1).length,1)
  manage('release',status().jobs.find(j=>j.player==='123'))
  assert.equal(db.history({player:'123'}).pending.length,1)
  poll({round:first,ack:{'123':18}},409)
  assert.equal(db.history({player:'123'}).pending.length,0)
  assert.equal(db.history({player:'123'}).held[0].delivery,'review')
  assert.deepEqual(db.reconcile().map(r=>r.seq),[1])
})

test('切换全手动只释放未交付，锁定在途和待核对记录，允许迟到确认',t=>{
  const {db,draw,poll,status,manage,advance}=setup(t)
  draw(sample)
  const soon=db.history({player:'7'})
  assert.equal(soon.pending.length,0)
  assert.equal(soon.held[0].delivery,'queued')
  assert.throws(()=>db.payout({entries:soon.held,paid:true},'bad','B'),/不可手动/)
  poll()
  poll({round:first,ack:{'123':18},review:['007']})
  draw()
  manage('manual')
  draw()
  advance(3600)
  assert.deepEqual(poll(),idle)
  assert.throws(()=>manage('auto'),/先核对/)
  assert.equal(db.history({player:'007'}).held.length,0)
  const list=db.history({player:'007',day:'2026-12-26'})
  assert.equal(list.held.length,1)
  assert.equal(list.held[0].delivery,'review')
  assert.equal(list.pending.length,2)
  assert.throws(()=>db.payout({entries:[...list.pending,...list.held],paid:true},'bad'),/不可手动/)
  assert.equal(db.payout({entries:list.pending,paid:true},'manual','B').total,72)
  assert.deepEqual(poll({round:first,ack:{'456':9}}),idle)
  const paid=db.history({player:'456'}).rounds[0].bets
  assert.throws(()=>db.payout({entries:paid,paid:false,confirmed:true},'cancel'),/不可手动/)
  manage('verified',status().jobs[0])
  manage('auto')
  assert.deepEqual(poll(),idle)
  assert.equal(db.stats().issued,135)
  assert.deepEqual(db.reconcile(),[])
})

test('无人中奖按局确认，空 ack 不清除正分；跨日仍按原局识别玩家',t=>{
  const {db,draw,poll,advance}=setup(t)
  draw([['000','00']])
  draw([['007','17'],['999','17'],['000','17']])
  assert.deepEqual(poll(),{round:first,rewards:[]})
  const batch=poll({round:first,ack:{}})
  assert.deepEqual(batch.rewards.map(b=>b.player),['007','999','000'])
  assert.deepEqual(poll({round:batch.round,ack:{}}),idle)
  advance(61)
  draw()
  assert.deepEqual(poll(),batch)
  const next=poll({round:batch.round,ack:{'007':36,'999':36,'000':36}})
  assert.equal(next.rewards[0].ref,'roulette-20261227-1-007')
  poll({round:next.round,ack:{'007':36}})
  assert.equal(db.stats().rounds,3)
  assert.equal(db.stats().issued,144)
  advance(400)
  assert.deepEqual(poll(),idle)
})

test('旧库及手动历史不补送，501、502 局正常领取，同局 51 人分批且只能确认已交付者',t=>{
  const s=setup(t,{disk:true,manual:true})
  s.draw()
  s.db.db.exec('DROP TABLE reward_jobs; DROP TABLE reward_control; DROP TABLE reward_events; PRAGMA user_version=2')
  s.restart()
  assert.equal(s.status().mode,'manual')
  assert.equal(s.db.history({player:'007'}).pending.length,1)
  s.db.sql(`INSERT INTO rounds(day,seq,stage,finished,outcome) VALUES('2026-12-26',500,'done',?,'17')`).run(Date.now())
  s.manage('auto')
  assert.deepEqual(s.poll(),idle)
  s.poll({round:first,ack:{'007':36}},409)
  const bets=Array.from({length:51},(_,i)=>[String(i),'17'])
  assert.equal(s.draw(bets).seq,501)
  assert.equal(s.draw().seq,502)
  let batch=s.poll()
  assert.equal(batch.round,'20261226-501')
  s.poll({round:batch.round,ack:{'050':36}},409)
  const refs=new Set()
  for(const size of [10,10,10,10,10,1,1]) {
    assert.equal(batch.rewards.length,size)
    for(const job of batch.rewards) refs.add(job.ref)
    batch=s.poll({round:batch.round,ack:Object.fromEntries(batch.rewards.map(b=>[b.player,b.points]))})
  }
  assert.deepEqual(batch,idle)
  assert.equal(refs.size,52)
  assert.equal(s.db.stats().issued,52*36)
})

test('待核对列表可翻页，迟到确认和过期网页不能重复派发',t=>{
  const {db,draw,poll,manage}=setup(t)
  draw(Array.from({length:21},(_,i)=>[String(i),'17']))
  for (let i=0;i<3;i++) poll()
  manage('manual')
  const page=db.rewards.status(true,2)
  assert.equal(page.pages,2)
  assert.equal(page.jobs.length,1)
  const job=page.jobs[0]
  assert.equal(job.player,'020')
  manage('release',job)
  const snapshot=db.history({player:'020'})
  assert.equal(snapshot.pending.length,1)
  assert.throws(()=>db.payout({entries:snapshot.pending,paid:true,modeVersion:1},'old'),/模式已变化/)
  poll({round:first,ack:{'020':36}},409)
  assert.throws(()=>db.payout({entries:snapshot.pending,paid:true,modeVersion:snapshot.modeVersion},'late'),/不可手动/)
  assert.equal(db.rewards.status(true).jobs[0].player,'020')
  assert.equal(db.stats().issued,0)
})

test('部分确认后先交付无人中奖局，确认空局时仅重送漏报的原 ref，重复入账被拦截',t=>{
  const {db,draw,poll,advance,status}=setup(t)
  const ledger=new Map()
  let balance=0
  function credit({ref,player,points}) {
    if (!ledger.has(ref)) {
      balance+=points
      ledger.set(ref,{player,points})
    }
    return ledger.get(ref)
  }
  draw([['000','00'],['007','00'],['999','0']],'00')
  draw([['123','red'],['789','black']],'0')
  const batch=poll()
  batch.rewards.forEach(credit)
  assert.equal(balance,72)
  const empty=poll({round:batch.round,ack:{'000':36}})
  assert.deepEqual(empty,{round:'20261226-2',rewards:[]})
  assert.equal(db.stats().issued,36)
  advance(10)
  const retry=poll({round:empty.round,ack:{}})
  assert.deepEqual(retry,{round:first,rewards:[{player:'007',points:36,ref:'roulette-'+first+'-007'}]})
  assert.equal(status().counts.empty,0)
  const {player,points}=credit(retry.rewards[0])
  const ack={round:retry.round,ack:{[player]:points}}
  assert.deepEqual(poll(ack),idle)
  assert.deepEqual(poll(ack),idle)
  assert.equal(balance,72)
  assert.equal(db.stats().issued,balance)
  assert.equal(status().counts.total,0)
  assert.equal(db.audit(2).length,1)
})

test('手动标记后收到迟到回执，冻结整批，重启后仍报警；核实不二次入账',t=>{
  const s=setup(t,{disk:true})
  s.draw()
  s.poll()
  s.manage('manual')
  s.manage('release',s.status().jobs[0])
  s.draw()
  const entries=s.db.history({player:'007'}).pending
  const {transfer:id}=s.db.payout({entries,paid:true},'manual','B','desk')
  assert.equal(s.db.stats().transferring,72)
  const ack={round:first,ack:{'007':36}}
  s.poll(ack,409)
  assert.equal(s.db.stats().transferring,36)
  assert.equal(s.db.stats().disputed,36)
  s.restart()
  assert.equal(s.db.receipt('manual').current,false)
  assert.equal(s.db.receipt('manual').blocked,true)
  assert.equal(s.db.unfinished('desk')[0].blocked,true)
  assert.equal(s.status().counts.review,1)
  assert.match(s.status().alerts[0],/待核对/)
  assert.deepEqual(s.db.reconcile().map(r=>r.seq),[1])
  const close=total=>s.db.finishTransfer({id,total},'desk','B')
  assert.throws(()=>close(72),/冲突/)
  const job=s.status().jobs[0]
  assert.throws(()=>s.manage('release',job),/均未到账/)
  s.manage('verified',job)
  assert.equal(s.db.receipt('manual').current,false)
  assert.equal(s.db.stats().disputed,0)
  assert.throws(()=>close(72),/变更/)
  close(36)
  close(36)
  s.poll(ack)
  assert.equal(s.db.stats().issued,72)
  assert.equal(s.db.stats().transferring,0)
  assert.deepEqual(s.db.unfinished(),[])
  assert.deepEqual(s.db.reconcile(),[])
  assert.deepEqual(s.db.audit(1).map(log=>log.method),['verified','batch'])
  assert.deepEqual(s.status().alerts,[])
})
test('手动已完成也须隔离迟到回执，核实两边均未到账后只能重新选择',t=>{
  const {db,draw,poll,status,manage}=setup(t)
  draw()
  poll()
  manage('manual')
  manage('release',status().jobs[0])
  const entries=db.history({player:'007'}).pending
  const {transfer:id}=db.payout({entries,paid:true},'original','B','desk')
  db.finishTransfer({id,total:36},'desk','B')
  poll({round:first,ack:{'007':36}},409)
  const job=status().jobs[0]
  assert.equal(db.stats().disputed,36)
  assert.equal(job.paid,1)
  db.rewards.manage({action:'release',id:job.id,version:job.version,modeVersion:status().version,
    confirmed:true,uncredited:true},true)
  assert.equal(db.receipt('original').current,false)
  assert.deepEqual(db.audit(1).map(l=>l.method),['cancel','single'])
  assert.equal(db.stats().unpaid,36)
  assert.throws(()=>db.payout({entries,paid:true},'stale','B','desk'),/更新/)
  assert.deepEqual(db.reconcile(),[])
})
test('成功轮询不等于确认，空局单独计数，超时报警，确认后自动消除',t=>{
  const {draw,poll,status,advance}=setup(t)
  draw([['007','00']])
  poll()
  advance(32)
  assert.match(status().alerts.join(),/轮询/)
  assert.equal(status().counts.empty,1)
  assert.equal(status().counts.total,0)
  poll()
  advance(29)
  const before=status()
  assert.equal(before.online,true)
  assert.equal(before.counts.emptyRetried,1)
  assert.equal(before.lastConfirm,null)
  assert.match(before.alerts.join(),/超过 1 分钟/)
  poll({round:first,ack:{}})
  assert.ok(status().lastConfirm)
  assert.deepEqual(status().alerts,[])
  assert.equal(status().counts.empty,0)
})

// 以服务端真实队列和模拟时钟驱动接入示例。无需网络、密钥或实际积分。
const clientOptions={origin:'https://roulette.example.invalid:21425',key:'x'.repeat(32),notice:()=>{}}
test('接入示例：入账后超时、上报回包丢失、补报领新局、空局重送，最终只入账一次',async t=>{
  const s=setup(t,{disk:true})
  s.draw([['000','00'],['007','00']],'00')
  s.draw([['999','red']],'0')
  s.draw([['789','black']])
  const stop=new AbortController(), ledger=new Map(), calls=[], credits=[]
  let balance=0, attempts=0
  function credit({ref,player,points}) {
    credits.push(ref)
    if (!ledger.has(ref)) {
      ledger.set(ref,{player,points})
      balance+=points
      if (player==='007') throw Error('已到账，接入方未拿到加分结果')
    }
    return ledger.get(ref).player===player && ledger.get(ref).points===points
  }
  await runRewards({...clientOptions,credit,signal:stop.signal},{
    send(url,{body}) {
      if (++attempts>15) { stop.abort(); throw Error('超出测试次数') }
      const request=JSON.parse(body)
      const result=s.poll(request)
      calls.push({request,result})
      if (calls.length===2) {
        s.restart()
        throw Error('服务器已确认 000，返回的空局丢失')
      }
      if (!s.status().counts.total && !s.status().counts.empty) stop.abort()
      return Response.json(result)
    },
    wait:ms=>s.advance(ms/1000)
  })
  assert.deepEqual(calls[1].request,{round:first,ack:{'000':36}})
  assert.deepEqual(calls[1].result,{round:'20261226-2',rewards:[]})
  assert.deepEqual(calls[2].request,calls[1].request)
  assert.equal(calls[2].result.round,'20261226-3')
  assert.deepEqual(calls[3].request,{round:'20261226-3',ack:{'789':2}})
  assert.deepEqual(calls.slice(-2).map(c=>c.request),[
    {round:first,ack:{'007':36}},{round:'20261226-2',ack:{}}
  ])
  assert.deepEqual(credits.map(ref=>ref.slice(-3)),['000','007','789','007'])
  assert.equal(credits[1],credits[3])
  assert.equal(balance,74)
  assert.equal(s.db.stats().issued,74)
  assert.equal(s.status().counts.total+s.status().counts.empty,0)
  assert.deepEqual(s.db.reconcile(),[])
})

test('接入示例：断网、限流、服务异常、损坏的批次重试原请求，冲突时只补报其他人',async ()=>{
  const stop=new AbortController(), calls=[], waits=[], credits=[]
  const batch={round:first,rewards:['007','123'].map(player=>({player,points:36,ref:'roulette-'+first+'-'+player}))}
  const replies=[Response.json(batch),null,new Response('',{status:429,headers:{'Retry-After':'7'}}),
    new Response('',{status:503}),new Response('{'),Response.json({...batch,rewards:[...batch.rewards,batch.rewards[0]]}),
    Response.json({round:first,rewards:[{...batch.rewards[0],ref:'bad'}]}),
    Response.json({error:'report_conflict',players:['007']},{status:409}),Response.json(idle)]
  await runRewards({...clientOptions,signal:stop.signal,credit:item=>{credits.push(item.player);return true}},{
    send(url,options) {
      calls.push({url:url.href,...options})
      const reply=replies.shift()
      if (!replies.length) stop.abort()
      if (!reply) throw Error('断网')
      return reply
    }, wait:ms=>waits.push(ms)
  })
  for (const call of calls) {
    assert.equal(call.url,clientOptions.origin+'/api/v1/rewards/poll')
    assert.equal(call.method,'POST')
    assert.equal(call.redirect,'manual')
    assert.equal(call.headers['X-Roulette-Key'],clientOptions.key)
    assert.equal(call.headers['Content-Type'],'application/json')
  }
  assert.deepEqual(credits,['007','123'])
  assert.deepEqual(waits,[2000,7000,10000,30000,60000,60000])
  assert.equal(calls[0].body,'{}')
  assert.equal(new Set(calls.slice(1,-1).map(c=>c.body)).size,1)
  assert.deepEqual(JSON.parse(calls[1].body),{round:first,ack:{'007':36,'123':36}})
  assert.deepEqual(JSON.parse(calls.at(-1).body),{round:first,ack:{'123':36}})
})

test('接入示例：拒绝明文地址，遇到重定向或鉴权错误停止，未核实入账不能回报',async ()=>{
  const options={...clientOptions,credit:()=>({queued:true})}
  const send=()=>new Response('',{status:401})
  await assert.rejects(runRewards({...options,origin:'http://localhost'},{send}),/HTTPS/)
  for (const status of [301,401,403,422])
    await assert.rejects(runRewards(options,{send:()=>new Response('',{status})}),new RegExp('HTTP '+status))
  const calls=[],stop=new AbortController()
  await runRewards({...options,signal:stop.signal},{wait:()=>{},send(url,{body}){
    calls.push(body)
    if (calls.length===1) return Response.json({round:first,rewards:[{player:'007',points:36,ref:'roulette-'+first+'-007'}]})
    stop.abort()
    return Response.json(idle)
  }})
  assert.deepEqual(calls,['{}','{}'])
})
