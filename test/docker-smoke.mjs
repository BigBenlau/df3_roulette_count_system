// 在独立项目、临时具名卷及回环端口运行。不会读取或改动正式数据库。
import {execFileSync} from 'node:child_process'
import {randomBytes} from 'node:crypto'
import {strict as assert} from 'node:assert'

const random=()=>randomBytes(10).toString('hex')
const project='df3_check_'+random()
const port=process.env.TEST_PORT || '37275'
const env={...process.env,STAFF_A_CODE:random(),STAFF_B_CODE:random(),ROULETTE_REWARDS_KEY:random()+random(),COMPOSE_PROJECT_NAME:project,
  DATA_VOLUME:project+'_data',APP_PORT:port,COOKIE_SECURE:'false',TRUST_PROXY:'false'}
function compose(args,input) {
  return execFileSync('docker',['compose','-f','compose.yaml','-p',project,...args],{
    env,input,stdio:[input?'pipe':'ignore','pipe','inherit'],encoding:'utf8'
  }).trim()
}
const base='http://127.0.0.1:'+port
async function api(path,cookie='',data) {
  const res=await fetch(base+'/api/'+path,{
    headers:{'Content-Type':'application/json','X-DF3':'1',connection:'close',cookie},
    method:data?'POST':'GET',body:data?JSON.stringify(data):undefined
  })
  assert.equal(res.status,200)
  return data?.code?res.headers.get('set-cookie').split(';')[0]:await res.json()
}
const login=code=>api('login','',{code})
try {
  const args=process.env.NODE_IMAGE?['--build-arg','NODE_IMAGE='+process.env.NODE_IMAGE]:[]
  compose(['build',...args,'app'])
  compose(['run','--rm','--no-deps','-T','app','node','--input-type=module'],`
    import {Store} from './store.js'
    const now=Date.now()
    const today=new Date(now+8*3600000).toISOString().slice(0,10)
    let time=Date.parse(today+'T12:00:00+08:00')-86400000
    const s=new Store(process.env.DB_PATH,()=>time)
    if(s.current().round) throw Error('不是空的测试卷')
    const op=(action,params={})=>s.operate({action,cursor:s.current().cursor,...params})
    for(let i=0;i<2;i++){
      op('start')
      op('save',{player:i?'7':'007',position:'17'})
      op('review')
      op('lock')
      op('draw',{outcome:'17'})
      if(i===0) s.payout({entries:s.history({}).rounds[0].bets,paid:true},'verification')
      time+=86400000
    }
    s.close()
  `)
  compose(['up','-d','--no-build','--wait'])
  const before=compose(['ps','-q','app'])
  assert.equal((await fetch(base+'/health')).status,200)
  const a=await login(env.STAFF_A_CODE)
  const original=await api('history',a)
  assert.equal(original.stats,undefined)
  const {stats}=await api('stats',a)
  assert.deepEqual(stats,{rounds:2,entries:2,players:1,waiting:1,wins:2,points:72,issued:36,unpaid:36,transferring:36,disputed:0})
  const {cursor}=await api('current',a)
  const next=await api('round',a,{action:'start',cursor})
  assert.equal(next.round.seq,2)
  await api('round',a,{action:'save',cursor:next.cursor,player:'008',position:'00'})
  compose(['up','-d','--no-build','--force-recreate','--wait'])
  assert.notEqual(before,compose(['ps','-q','app']))
  for (const code of [env.STAFF_A_CODE,env.STAFF_B_CODE]) {
    const token=await login(code)
    assert.deepEqual(await api('history',token),original)
  }
  const newToken=await login(env.STAFF_A_CODE)
  assert.deepEqual((await api('stats',newToken)).stats,stats)
  const [open]=(await api('stats',newToken)).rewards.unfinished
  await api('transfer',newToken,{id:open.id,total:36})
  assert.equal((await api('stats',newToken)).stats.transferring,0)
  assert.deepEqual(await api('check',newToken),[])
  const current=await api('current',newToken)
  assert.equal(current.round.stage,'open')
  assert.equal(current.round.seq,2)
  assert.deepEqual([current.bets[0].player,current.bets[0].position],['008','00'])
  const poll=async data=>{
    const result=await fetch(base+'/api/v1/rewards/poll',{method:'POST',body:JSON.stringify(data),
      headers:{'Content-Type':'application/json','X-Roulette-Key':env.ROULETTE_REWARDS_KEY}})
    assert.equal(result.status,200)
    return result.json()
  }
  await api('rewards',newToken,{action:'auto',modeVersion:0,confirmed:true})
  assert.deepEqual(await poll({}),{round:null})
  let cursorAfter=current.cursor
  for (const action of ['review','lock','draw']) {
    cursorAfter=(await api('round',newToken,{action,cursor:cursorAfter,outcome:'00'})).cursor
  }
  const batch=await poll({})
  assert.deepEqual(batch.rewards,[{player:'008',points:36,ref:'roulette-'+batch.round+'-008'}])
  compose(['up','-d','--no-build','--force-recreate','--wait'])
  assert.deepEqual(await poll({round:batch.round,ack:{'008':36}}),{round:null})
  const after=await api('stats',await login(env.STAFF_A_CODE))
  assert.equal(after.rewards.mode,'auto')
  assert.equal(after.stats.issued,72)
  console.log('通过：重建后保留手动历史、未完成局及自动任务，受理重启前交付的奖励确认')
} finally {
  compose(['down','--volumes','--rmi','local'])
}
