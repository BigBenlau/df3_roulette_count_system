import { Problem } from './protocol.js'

const delay=[30,60,120,300]
const batchSize=10
const refPrefix='roulette-'
const roundName=r=>r.day.replaceAll('-','')+'-'+r.seq
const idle={round:null}

// 只为启用后新开奖的局建任务。切换模式或迁移旧库时绝不按未派标记回填。
export function initializeRewards(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS reward_control (
      id INTEGER PRIMARY KEY CHECK(id=1), mode TEXT NOT NULL CHECK(mode IN ('manual','auto')),
      version INTEGER NOT NULL DEFAULT 0, revision INTEGER NOT NULL DEFAULT 0
    ) STRICT;
    INSERT OR IGNORE INTO reward_control(id,mode) VALUES(1,'manual');
    CREATE TABLE IF NOT EXISTS reward_jobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT, roundId INTEGER NOT NULL REFERENCES rounds(id),
      betId INTEGER UNIQUE REFERENCES bets(id), ref TEXT NOT NULL UNIQUE,
      state TEXT NOT NULL CHECK(state IN ('queued','sent','review','confirmed','manual')),
      attempts INTEGER NOT NULL DEFAULT 0, firstAt INTEGER, lastAt INTEGER, dueAt INTEGER,
      confirmedAt INTEGER, reason TEXT, reported INTEGER, version INTEGER NOT NULL DEFAULT 0,
      CHECK((state IN ('queued','sent'))=(dueAt IS NOT NULL)),
      CHECK((state='confirmed')=(confirmedAt IS NOT NULL))
    ) STRICT;
    CREATE UNIQUE INDEX IF NOT EXISTS empty_round ON reward_jobs(roundId) WHERE betId IS NULL;
    CREATE INDEX IF NOT EXISTS next_reward ON reward_jobs(dueAt,id) WHERE dueAt IS NOT NULL;
    CREATE INDEX IF NOT EXISTS round_rewards ON reward_jobs(roundId,dueAt,id);
    CREATE INDEX IF NOT EXISTS unresolved ON reward_jobs(state,firstAt,id) WHERE state IN ('sent','review');
    CREATE TABLE IF NOT EXISTS reward_events (
      id INTEGER PRIMARY KEY, time INTEGER NOT NULL, role TEXT NOT NULL,
      action TEXT NOT NULL, round TEXT, player TEXT, points INTEGER
    ) STRICT;
    PRAGMA user_version=3;
  `)
}

export class Rewards {
  lastPoll=null
  get online() {
    return this.lastPoll!==null && this.store.clock()-this.lastPoll<=30000
  }
  constructor(store) {
    this.store=store
    this.sql=store.sql.bind(store)
    store.write(()=>this.upgradePendingRefs())
  }
  // 只给从未交付的旧任务换号。已经交付的原号必须保留，暂停重试，以免重复入账。
  upgradePendingRefs() {
    const jobs=this.sql(`SELECT j.id,j.attempts,r.day,r.seq,b.player FROM reward_jobs j
      JOIN bets b ON b.id=j.betId JOIN rounds r ON r.id=j.roundId
      WHERE j.dueAt IS NOT NULL AND j.ref NOT GLOB ?`).all(refPrefix+'*')
    for (const job of jobs) {
      const round=roundName(job)
      if (job.attempts===0) {
        this.sql('UPDATE reward_jobs SET ref=? WHERE id=?').run(refPrefix+round+'-'+job.player,job.id)
      } else {
        this.hold(job,'legacy_ref')
        this.event('system','legacy_ref',round,job.player)
      }
    }
    if (jobs.length) this.changed()
  }
  control() {
    return this.sql('SELECT mode,version,revision FROM reward_control WHERE id=1').get()
  }
  changed() {
    this.sql('UPDATE reward_control SET revision=revision+1 WHERE id=1').run()
  }
  event(role,action,round=null,player=null,points=null) {
    this.sql('INSERT INTO reward_events(time,role,action,round,player,points) VALUES(?,?,?,?,?,?)')
      .run(this.store.clock(),role,action,round,player,points)
  }
  // 调用方仍在开奖事务内。无人中奖只建局级通知，永不写入零分派发记录。
  enqueue(id,day,seq,now) {
    if (this.control().mode!=='auto') return
    const round=roundName({day,seq})
    const added=this.sql(`INSERT INTO reward_jobs(roundId,betId,ref,state,dueAt)
      SELECT roundId,id,?||player,'queued',? FROM bets
      WHERE roundId=? AND points>0 ORDER BY id`).run(refPrefix+round+'-',now,id)
    if (!added.changes) this.sql(`INSERT INTO reward_jobs(roundId,ref,state,dueAt)
      VALUES(?,?,'queued',?)`).run(id,round,now)
  }
  // 先保存交付期限再返回。响应丢失时，相同 ref 到期后可再次领取。
  claim(now) {
    const next=this.sql(`SELECT roundId FROM reward_jobs WHERE dueAt<=? ORDER BY dueAt,id LIMIT 1`).get(now)
    if (!next) return idle
    const jobs=this.sql(`SELECT j.id,j.ref,j.attempts,r.day,r.seq,b.player,b.points FROM reward_jobs j
      JOIN rounds r ON r.id=j.roundId LEFT JOIN bets b ON b.id=j.betId
      WHERE j.roundId=? AND j.dueAt<=? ORDER BY j.dueAt,j.id LIMIT ?`).all(next.roundId,now,batchSize)
    const deliver=this.sql(`UPDATE reward_jobs SET state='sent',attempts=attempts+1,version=version+1,
      firstAt=COALESCE(firstAt,?),lastAt=?,dueAt=? WHERE id=?`)
    const rewards=[]
    for (const {id,attempts,player,points,ref} of jobs) {
      deliver.run(now,now,now+1000*delay[Math.min(attempts,delay.length-1)],id)
      if (player!==null) rewards.push({player,points,ref})
    }
    return {round:roundName(jobs[0]),rewards}
  }
  confirm(job,now,role) {
    this.sql(`UPDATE reward_jobs SET state='confirmed',confirmedAt=?,dueAt=NULL,version=version+1
      WHERE id=?`).run(now,job.id)
    if (job.betId===null) return
    const bet=this.sql(`UPDATE bets SET paid=1,paidAt=?,version=version+1
      WHERE id=? AND paid=0 RETURNING version`).get(now,job.betId)
    if (!bet) throw new Problem('派发状态已改变，请重新核对',409)
    this.sql(`INSERT INTO payouts(betId,time,role,method,oldStatus,newStatus,batch,version)
      VALUES(?,?,?,?,0,1,?,?)`).run(job.betId,now,role,role==='system'?'auto':'verified',job.ref,bet.version)
    this.store.summaries.clear()
  }
  hold(job,reason,amount=null) {
    this.sql(`UPDATE reward_jobs SET state='review',reason=?,reported=?,dueAt=NULL,version=version+1
      WHERE id=?`).run(reason,amount,job.id)
  }
  // 先验证整份上报，再结清。冲突只写入证据和隔离状态，不确认其中任何一人。
  report({round,day,seq,players,ack},now) {
    const r=this.sql(`SELECT id FROM rounds WHERE day=? AND seq=? AND stage='done'`).get(day,seq)
    if (!r || !this.sql('SELECT 1 FROM reward_jobs WHERE roundId=? AND attempts>0 LIMIT 1').get(r.id)) {
      this.event('system','unknown_round',round)
      return {error:'report_conflict'}
    }
    if (!players.length) {
      const empty=this.sql('SELECT * FROM reward_jobs WHERE roundId=? AND betId IS NULL').get(r.id)
      if (empty?.state==='sent') this.confirm(empty,now,'system')
      return
    }
    const find=this.sql(`SELECT j.*,b.points,b.player,b.paid FROM bets b JOIN reward_jobs j ON j.betId=b.id
      WHERE b.roundId=? AND b.player=?`)
    const conflicts=[], valid=[]
    for (const player of players) {
      const job=find.get(r.id,player)
      const amount=ack[player]
      if (!job?.attempts || job.state==='manual' || (amount!==undefined &&
        (amount!==job.points || job.state==='review'))) {
        conflicts.push(player)
        this.event('system','conflict',round,player,amount)
        // 已解锁但还未手动派发时，迟到的入账证据必须重新阻止转分。
        if (job?.state==='sent' || job?.state==='review' ||
          (job?.state==='manual' && !job.paid && amount!==undefined)) this.hold(job,'conflict',amount)
      } else if (job.state==='sent') valid.push(job)
    }
    if (conflicts.length) return {error:'report_conflict',players:conflicts}
    for (const job of valid) {
      if (ack[job.player]!==undefined) this.confirm(job,now,'system')
      else {
        this.hold(job,'review')
        this.event('system','review',round,job.player)
      }
    }
  }
  poll(report) {
    const now=this.store.clock()
    const result=this.store.write(()=>{
      const changes=this.sql('SELECT total_changes() AS n')
      const before=changes.get().n
      const conflict=report.round && this.report(report,now)
      const body=conflict || (this.control().mode==='auto' ? this.claim(now) : idle)
      const changed=changes.get().n!==before
      if (changed) this.changed()
      return {status:conflict?409:200,body,changed}
    })
    if (result.status===200) this.lastPoll=now
    return result
  }
  status(configured,page=1) {
    if (!Number.isSafeInteger(page) || page<1) throw new Problem('待核对页码无效')
    const counts=this.sql(`SELECT COUNT(*) total,COALESCE(SUM(state='queued'),0) queued,
      COALESCE(SUM(state='review'),0) review,COALESCE(SUM(attempts>1),0) retried,
      MIN(firstAt) oldest FROM reward_jobs WHERE state IN ('queued','sent','review') AND betId IS NOT NULL`).get()
    const pages=Math.max(1,Math.ceil((counts.total-counts.queued)/20))
    page=Math.min(page,pages)
    const jobs=this.sql(`SELECT j.id,j.version,j.state,j.reason,j.reported,j.ref,j.attempts,j.lastAt,j.dueAt,b.points,b.player
      FROM reward_jobs j JOIN bets b ON b.id=j.betId
      WHERE j.state IN ('sent','review') ORDER BY j.state,j.firstAt,j.id LIMIT 20 OFFSET ?`).all((page-1)*20)
    const events=this.sql(`SELECT time,action,round,player,points FROM reward_events ORDER BY id DESC LIMIT 5`).all()
    return {...this.control(),configured,lastPoll:this.lastPoll,online:this.online,counts,jobs,events,page,pages}
  }
  manage(data,configured) {
    if (data.confirmed!==true) throw new Problem('请再次确认操作')
    this.store.write(()=>{
      const {mode,version}=this.control()
      if (data.modeVersion!==version) throw new Problem('派发模式已变化，请重新核对',409)
      if (data.action==='manual' || data.action==='auto') {
        if (mode===data.action) throw new Problem('派发模式已变化',409)
        if (data.action==='auto') {
          if (!configured) throw new Problem('请先配置轮询密钥',409)
          if (this.sql(`SELECT 1 FROM reward_jobs WHERE state IN ('sent','review') AND betId IS NOT NULL LIMIT 1`).get())
            throw new Problem('请先核对已交付的奖励',409)
        } else {
          // 切换不能取消对方已收到的任务，只释放从未交付的奖励。
          this.sql("DELETE FROM reward_jobs WHERE state='queued'").run()
        }
        this.sql('UPDATE reward_control SET mode=?,version=version+1 WHERE id=1').run(data.action)
        this.event('A',data.action)
      } else {
        if (!['verified','release'].includes(data.action) || !Number.isSafeInteger(data.id))
          throw new Problem('操作无效')
        const job=this.sql(`SELECT j.*,b.player,b.points,r.day,r.seq FROM reward_jobs j
          JOIN bets b ON b.id=j.betId JOIN rounds r ON r.id=j.roundId WHERE j.id=?`).get(data.id)
        if (!job || job.version!==data.version || !(job.state==='review' || (mode==='manual' && job.state==='sent')))
          throw new Problem('记录已变化或仍在自动派发，请重新核对',409)
        if (data.action==='verified') this.confirm(job,this.store.clock(),'A')
        else this.sql(`UPDATE reward_jobs SET state='manual',dueAt=NULL,version=version+1 WHERE id=?`).run(job.id)
        this.event('A',data.action,roundName(job),job.player,job.points)
      }
      this.changed()
    })
  }
}
