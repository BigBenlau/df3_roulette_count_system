import { Problem } from './protocol.js'

const retrySeconds=[10,30,60]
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
    CREATE INDEX IF NOT EXISTS confirmed_time ON reward_jobs(confirmedAt) WHERE confirmedAt IS NOT NULL;
    CREATE INDEX IF NOT EXISTS pending_jobs ON reward_jobs(state,firstAt) WHERE state IN ('queued','sent','review');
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
  // 按可交付时间选批次。等待重试的单笔奖励不阻塞其他局。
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
      const wait=retrySeconds[Math.min(attempts,retrySeconds.length-1)]
      deliver.run(now,now,now+1000*wait,id)
      if (player!==null) rewards.push({player,points,ref})
    }
    return {round:roundName(jobs[0]),rewards}
  }
  confirm(job,now,role) {
    this.sql(`UPDATE reward_jobs SET state='confirmed',confirmedAt=?,dueAt=NULL,version=version+1
      WHERE id=?`).run(now,job.id)
    if (job.betId===null) return
    this.store.mark(job.betId,role==='system'?0:job.paid,true,now,role,role==='system'?'auto':'verified',job.ref)
  }
  hold(job,reason,amount=null) {
    if (job.paid) this.store.summaries.clear()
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
        // 即使已经人工标记或转分，迟到的入账证据也必须冻结收据并通知主控。
        if (['sent','review','manual'].includes(job?.state)) this.hold(job,'conflict',amount)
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
  // 轮询、实际确认、空局回执分别监控。按服务端时间判断，静默断线也能报警。
  monitor(configured) {
    const now=this.store.clock()
    const control=this.control()
    const counts=this.sql(`SELECT COUNT(betId) total,
      COUNT(betId) FILTER (WHERE state='queued') queued,
      COUNT(betId) FILTER (WHERE state='review') review,
      COUNT(betId) FILTER (WHERE state='review' AND reason='conflict') conflicts,
      COUNT(betId) FILTER (WHERE attempts>1) retried,
      COUNT(*) FILTER (WHERE betId IS NULL) empty,
      COUNT(*) FILTER (WHERE betId IS NULL AND attempts>1) emptyRetried,
      COUNT(*) FILTER (WHERE state<>'review' AND COALESCE(firstAt,dueAt)<=?) overdue,
      MIN(COALESCE(firstAt,dueAt)) oldest
      FROM reward_jobs WHERE state IN ('queued','sent','review')`).get(now-60000)
    const {lastConfirm}=this.sql(`SELECT MAX(confirmedAt) lastConfirm FROM reward_jobs WHERE confirmedAt IS NOT NULL`).get()
    const {stale}=this.sql(`SELECT COUNT(*) stale FROM transfers t WHERE finished IS NULL AND marked<=?
      AND EXISTS(SELECT 1 FROM payouts p JOIN bets b ON b.id=p.betId AND b.version=p.version
        WHERE p.batch=t.batch AND b.paid=1)`).get(now-120000)
    const alerts=[]
    if (counts.review) alerts.push(`${counts.conflicts?'入账冲突':'暂停转分'} · ${counts.review} 笔待核对`)
    if (control.mode==='auto') {
      if (!configured) alerts.push('自动派发缺少密钥')
      else if (!this.online) alerts.push('自动派发未收到近期轮询')
      if (counts.overdue) alerts.push(`${counts.overdue} 项超过 1 分钟未确认`)
    } else if (counts.total>counts.queued+counts.review) alerts.push('已暂停在途奖励，请核对')
    if (stale) alerts.push(`${stale} 批手动转分待核实`)
    const recent=this.sql('SELECT action,time FROM reward_events ORDER BY id DESC LIMIT 1').get()
    if (!counts.review && recent?.time>now-60000 && ['unknown_round','conflict'].includes(recent.action))
      alerts.push('收到异常上报，请核对记录')
    return {...control,configured,lastPoll:this.lastPoll,online:this.online,lastConfirm,counts,alerts}
  }
  status(configured,page=1,health=this.monitor(configured)) {
    if (!Number.isSafeInteger(page) || page<1) throw new Problem('待核对页码无效')
    const {counts}=health
    const pages=Math.max(1,Math.ceil((counts.total-counts.queued)/20))
    page=Math.min(page,pages)
    const jobs=this.sql(`SELECT j.id,j.version,j.state,j.reason,j.reported,j.ref,j.attempts,j.lastAt,j.dueAt,b.points,b.player,b.paid
      FROM reward_jobs j JOIN bets b ON b.id=j.betId
      WHERE j.state IN ('sent','review') ORDER BY j.state,j.firstAt,j.id LIMIT 20 OFFSET ?`).all((page-1)*20)
    const events=this.sql(`SELECT time,action,round,player,points FROM reward_events ORDER BY id DESC LIMIT 5`).all()
    return {...health,jobs,events,page,pages,unfinished:this.store.unfinished()}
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
        const job=this.sql(`SELECT j.*,b.player,b.points,b.paid,r.day,r.seq FROM reward_jobs j
          JOIN bets b ON b.id=j.betId JOIN rounds r ON r.id=j.roundId WHERE j.id=?`).get(data.id)
        if (!job || job.version!==data.version || !(job.state==='review' || (mode==='manual' && job.state==='sent')))
          throw new Problem('记录已变化或仍在自动派发，请重新核对',409)
        if (data.action==='verified') this.confirm(job,this.store.clock(),'A')
        else {
          // 必须明确核实两边都未到账。撤销原人工标记，使旧收据永久失效。
          if (job.paid) {
            if (data.uncredited!==true) throw new Problem('请核实自动和手动均未到账',409)
            this.store.mark(job.betId,1,false,this.store.clock(),'A','cancel',job.ref)
          }
          this.sql(`UPDATE reward_jobs SET state='manual',dueAt=NULL,version=version+1 WHERE id=?`).run(job.id)
        }
        this.event('A',data.action,roundName(job),job.player,job.points)
      }
      this.changed()
    })
  }
}
