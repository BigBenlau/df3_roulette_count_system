// 可选容量演练。使用临时磁盘数据库，模拟两个活动日各 500 局，每局 50 人。
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,statSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Store} from '../store.js'

const dir=mkdtempSync(join(tmpdir(),'df3-activity-'))
const file=join(dir,'simulation.sqlite')
let now, cursor='0', full=0, delta=0
const db=new Store(file,()=>now)
function run(action,params) {
  const reply=db.operate({action,cursor,delta:true,...params})
  cursor=reply.cursor
  return reply
}
const saves=[]
const bytes=x=>Buffer.byteLength(JSON.stringify(x))
const started=performance.now()
try {
  for (const day of ['2026-12-26','2026-12-27']) {
    now=Date.parse(day+'T09:00:00+08:00')
    for (let seq=1;seq<=500;seq++) {
      const {round}=run('start')
      assert.equal(round.seq,seq)
      assert.equal(round.day,day)
      for(let player=0;player<50;player++) {
        const t=performance.now()
        const reply=run('save',{player:String(player),position:player%2?'17':'red'})
        saves.push(performance.now()-t)
        if (seq===500) {
          delta+=bytes(reply)
          full+=bytes(db.current())
        }
      }
      run('review')
      run('lock')
      assert.equal(run('draw',{outcome:'17'}).bets.length,50)
      now+=60000
    }
    assert.equal(db.stats({start:day,end:day}).entries,25000)
  }
  const elapsed=performance.now()-started
  const stats=db.stats({start:'2026-12-26',end:'2026-12-27'})
  assert.deepEqual([stats.rounds,stats.entries,stats.wins,stats.points],[1000,50000,25000,900000])
  const times=[]
  for (let i=0;i<100;i++) {
    const t=performance.now()
    const list=db.history({player:'7',day:'today'})
    times.push(performance.now()-t)
    assert.equal(list.pending.length,500)
    assert.equal(list.rounds.length,10)
    assert.equal(list.rounds[0].bets[0].player,'007')
  }
  const entries=db.history({player:'007',day:'today'}).pending
  const batch=db.payout({entries,paid:true},'bulk','B','desk')
  assert.equal(batch.total,18000)
  assert.equal(db.stats().transferring,18000)
  db.finishTransfer({id:batch.transfer,total:18000},'desk','B')
  assert.equal(db.stats().transferring,0)
  assert.equal(db.stats().issued,18000)
  assert.deepEqual(db.reconcile(),[])
  const p95=times=>times.sort((a,b)=>a-b)[Math.ceil(times.length*0.95)-1].toFixed(2)
  console.log('1000 局 / 50000 笔，耗时 %s s，SQLite 保存 p95 %s ms，查玩家 p95 %s ms',
    (elapsed/1000).toFixed(2),p95(saves),p95(times))
  console.log('两天各抽第 500 局，登记响应正文 %d → %d 字节，减少 %s%%',full,delta,(100*(1-delta/full)).toFixed(1))
} finally {
  db.close()
  console.log('主数据库文件 %d 字节',statSync(file).size)
  rmSync(dir,{recursive:true,force:true})
}
