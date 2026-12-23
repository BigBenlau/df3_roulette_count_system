import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { numbers, playerNumber, positions, score } from './public/rules.js'
import { Problem, validDay } from './protocol.js'
import { Rewards, initializeRewards } from './rewards.js'

export { Problem }
function requireThat(valid, message, status) {
  if (!valid) throw new Problem(message, status)
}
export const localDay = time => new Date(time + 8 * 3600000).toISOString().slice(0,10)
const view = 'id, day, seq, stage, finished, outcome, revision'
const pageSize = 10
const cursor = r => r ? r.id + '.' + r.revision : '0'
const conflict = '数据已更新，请核对最新记录后再操作'
const transitions = {
  open: {save:'open', undo:'open', 'undo-all':'open', review:'review'},
  review: {resume:'open', lock:'locked'},
  locked: {draw:'done'}
}

export class Store {
  statements = new Map()
  summaries = new Map()
  constructor(filename, clock = Date.now) {
    this.clock = clock
    if (filename !== ':memory:') mkdirSync(dirname(filename), {recursive:true, mode:0o700})
    this.db = new DatabaseSync(filename)
    try {
      const version=this.sql('PRAGMA user_version').get().user_version
      if (version>4) throw new Error('数据库版本较新，请使用对应版本的程序')
      this.db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;')
      if (version===1) this.db.exec('PRAGMA foreign_keys=OFF')
      if (version<4) this.write(()=>{
        if (version<2) this.initialize(version)
        initializeRewards(this.db)
        // 旧标记没有转分凭据，保留历史原状，不生成待办或重新派发。
        this.db.exec(`CREATE TABLE IF NOT EXISTS transfers (
          id INTEGER PRIMARY KEY, batch TEXT NOT NULL UNIQUE, device TEXT NOT NULL, marked INTEGER NOT NULL,
          finished INTEGER, closedBy TEXT, CHECK((finished IS NULL)=(closedBy IS NULL))
        ) STRICT;
        CREATE INDEX IF NOT EXISTS open_transfers ON transfers(marked) WHERE finished IS NULL;
        PRAGMA user_version=4;`)
      })
      this.db.exec('PRAGMA foreign_keys=ON; CREATE INDEX IF NOT EXISTS by_batch ON payouts(batch)')
      this.rewards=new Rewards(this)
    } catch (err) {
      this.close()
      throw err
    }
  }
  initialize(version) {
    // 旧库只重建局次表，保留原始 ID 及下注、派发记录的关联。迁移失败时整笔回滚。
    if (version===1) this.db.exec(`
      CREATE TEMP TABLE old_rounds AS
        SELECT id,stage,finished,outcome,revision,date(finished/1000,'unixepoch','+8 hours') AS day FROM rounds;
      DROP TABLE rounds;
    `)
    this.db.exec(`
      CREATE TABLE rounds (
        id INTEGER PRIMARY KEY, day TEXT, seq INTEGER CHECK(seq>0),
        stage TEXT NOT NULL CHECK(stage IN ('open','review','locked','done')),
        finished INTEGER, outcome TEXT,
        revision INTEGER NOT NULL DEFAULT 1, UNIQUE(day,seq),
        CHECK ((stage='done')=(finished IS NOT NULL) AND (stage='done')=(outcome IS NOT NULL)
          AND (stage='done')=(day IS NOT NULL) AND (stage='done')=(seq IS NOT NULL))
      ) STRICT;
      CREATE UNIQUE INDEX IF NOT EXISTS active ON rounds((1)) WHERE stage!='done';
      CREATE TABLE IF NOT EXISTS bets (
        id INTEGER PRIMARY KEY AUTOINCREMENT, roundId INTEGER NOT NULL REFERENCES rounds(id),
        player TEXT NOT NULL CHECK(player GLOB '[0-9][0-9][0-9]'), position TEXT NOT NULL,
        points INTEGER CHECK(points IN (0,2,9,18,36)), paid INTEGER NOT NULL DEFAULT 0,
        paidAt INTEGER, version INTEGER NOT NULL DEFAULT 0,
        UNIQUE(roundId,player), CHECK(paid IN (0,1) AND paid=(paidAt IS NOT NULL)),
        CHECK(paid=0 OR COALESCE(points,0)>0)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS lookup ON bets(player,roundId);
      CREATE TABLE IF NOT EXISTS payouts (
        id INTEGER PRIMARY KEY, betId INTEGER NOT NULL REFERENCES bets(id), time INTEGER NOT NULL,
        role TEXT NOT NULL, method TEXT NOT NULL, oldStatus INTEGER NOT NULL, newStatus INTEGER NOT NULL,
        batch TEXT NOT NULL, version INTEGER NOT NULL, UNIQUE(betId,version)
      ) STRICT;
      CREATE TRIGGER IF NOT EXISTS fixed_result BEFORE UPDATE ON rounds WHEN OLD.stage='done'
        BEGIN SELECT RAISE(ABORT,'confirmed'); END;
      CREATE TRIGGER IF NOT EXISTS fixed_bet BEFORE UPDATE OF player,position,roundId ON bets
        WHEN (SELECT stage FROM rounds WHERE id=OLD.roundId)!='open'
        BEGIN SELECT RAISE(ABORT,'closed'); END;
      CREATE TRIGGER IF NOT EXISTS fixed_points BEFORE UPDATE OF points ON bets WHEN OLD.points IS NOT NULL
        BEGIN SELECT RAISE(ABORT,'scored'); END;
      CREATE TRIGGER IF NOT EXISTS no_delete BEFORE DELETE ON bets
        WHEN (SELECT stage FROM rounds WHERE id=OLD.roundId)!='open'
        BEGIN SELECT RAISE(ABORT,'closed'); END;
      CREATE TRIGGER IF NOT EXISTS no_insert BEFORE INSERT ON bets
        WHEN (SELECT stage FROM rounds WHERE id=NEW.roundId)!='open'
        BEGIN SELECT RAISE(ABORT,'closed'); END;
    `)
    if (version===1) {
      this.db.exec(`
        INSERT INTO rounds(id,day,seq,stage,finished,outcome,revision)
          SELECT id,day,CASE WHEN stage='done' THEN row_number() OVER (PARTITION BY day ORDER BY finished,id) END,
            stage,finished,outcome,revision FROM old_rounds;
        DROP TABLE old_rounds;
      `)
      if (this.sql('PRAGMA foreign_key_check').get()) throw new Error('局次关联异常，已取消升级')
    }
  }
  close() { this.statements.clear(); this.db.close() }
  sql(query) {
    // 只缓存固定模板。玩家、日期、位置等全部通过参数绑定。
    if (!this.statements.has(query)) this.statements.set(query,this.db.prepare(query))
    return this.statements.get(query)
  }
  write(fn) {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = fn()
      this.db.exec('COMMIT')
      return result
    } catch (err) {
      this.db.exec('ROLLBACK')
      throw err
    }
  }
  latest() { return this.sql(`SELECT ${view} FROM rounds ORDER BY id DESC LIMIT 1`).get() }
  currentTag() { return cursor(this.latest()) + '-' + localDay(this.clock()) }
  nextSeq(day) {
    return this.sql('SELECT COALESCE(MAX(seq),0)+1 AS seq FROM rounds WHERE day=?').get(day).seq
  }
  current(change) {
    const today = localDay(this.clock())
    const round = this.latest() ?? null
    // 开奖前仅预览当天的下一个局号，跨日不改变本局 ID 和下注。
    if (round && round.stage!=='done') {
      round.day=today
      round.seq=this.nextSeq(today)
    }
    const state={cursor:cursor(round),today,round}
    if (change) return {...state,change}
    // 本局不需要派奖字段，派奖变动也不影响本局的同步版本。
    const bets = round ? this.sql('SELECT id,player,position,points FROM bets WHERE roundId=? ORDER BY id').all(round.id) : []
    return {...state,bets}
  }
  operate(data) {
    return this.write(() => {
      const r = this.latest()
      requireThat(data.cursor === cursor(r), conflict, 409)
      const action = data.action
      if (action === 'start') {
        requireThat(!r || r.stage==='done','请先完成本局',409)
        this.sql("INSERT INTO rounds(stage) VALUES('open')").run()
        return this.current()
      }
      requireThat(r && r.stage!=='done','本局未开始或已经开奖',409)
      const next = typeof action==='string' && transitions[r.stage][action]
      requireThat(typeof next==='string','当前阶段不允许此操作',409)
      const outcome = action==='draw' ? data.outcome : null
      let change
      if (action==='save') {
        const player = playerNumber(data.player)
        requireThat(player, '请输入 1 至 3 位数字编号')
        requireThat(positions.has(data.position),'请选择有效下注位置')
        let id = data.id ?? null
        requireThat(id===null || Number.isSafeInteger(id),'记录无效')
        const prior = this.sql('SELECT id FROM bets WHERE roundId=? AND player=?').get(r.id,player)
        requireThat(!prior || prior.id===id, `玩家 ${player} 本局已登记`,409)
        if (id!==null) {
          const result = this.sql('UPDATE bets SET player=?,position=? WHERE roundId=? AND id=?')
            .run(player,data.position,r.id,id)
          requireThat(result.changes===1,'找不到该记录',409)
        } else {
          id=this.sql('INSERT INTO bets(roundId,player,position) VALUES(?,?,?)').run(r.id,player,data.position).lastInsertRowid
        }
        change={id,player,position:data.position,points:null}
      } else if (action==='undo') {
        requireThat(Number.isSafeInteger(data.id),'记录无效')
        const deleted = this.sql('DELETE FROM bets WHERE id=? AND roundId=?').run(data.id,r.id)
        requireThat(deleted.changes===1,'记录已撤销',409)
        change={id:data.id,removed:true}
      } else if (action==='undo-all') {
        requireThat(data.confirmed===true && Number.isSafeInteger(data.count) && data.count>0,'请确认撤销本局全部下注')
        const deleted=this.sql('DELETE FROM bets WHERE roundId=?').run(r.id)
        requireThat(deleted.changes===data.count,conflict,409)
      } else if (action==='review') {
        requireThat(this.sql('SELECT 1 FROM bets WHERE roundId=?').get(r.id),'请先登记玩家')
      } else if (action==='draw') {
        requireThat(numbers.includes(outcome),'请选择正确的落号')
        const now = this.clock()
        const day = localDay(now)
        const update = this.sql('UPDATE bets SET points=? WHERE id=?')
        for (const bet of this.sql('SELECT id,position FROM bets WHERE roundId=?').all(r.id)) {
          update.run(score(bet.position,outcome),bet.id)
        }
        const seq=this.nextSeq(day)
        this.sql(`UPDATE rounds SET stage='done',day=?,seq=?,outcome=?,finished=?,revision=revision+1 WHERE id=?`)
          .run(day,seq,outcome,now,r.id)
        this.rewards.enqueue(r.id,day,seq,now)
        this.summaries.clear()
        return this.current()
      }
      this.sql('UPDATE rounds SET stage=?,revision=revision+1 WHERE id=?').run(next,r.id)
      // 版本匹配时客户端已有本局快照。登记或撤销只需回传发生变化的一笔。
      return this.current(data.delta===true && change)
    })
  }
  // 历史页只同步已开奖的数据。
  historyTag() {
    const {last,flags} = this.sql(`SELECT (SELECT COALESCE(MAX(id),0) FROM rounds WHERE stage='done') last,
      (SELECT COALESCE(MAX(id),0) FROM payouts) flags`).get()
    return last + '-' + flags + '-' + localDay(this.clock()) + '-' + this.rewards.control().revision
  }
  // 日期已在开奖时按 UTC+8 写入。先按日期筛选，再对整个区间去重。
  stats({start='',end=''}={}) {
    if (start==='today') start=end=localDay(this.clock())
    requireThat((!start && !end) || (validDay(start) && validDay(end) && start<=end),'请选择有效的起止日期')
    const key=start+'/'+end
    if (this.summaries.has(key)) return this.summaries.get(key)
    const stats=this.sql(`SELECT COUNT(DISTINCT r.id) rounds, COUNT(b.id) entries,
      COUNT(DISTINCT b.player) players, COALESCE(SUM(b.points>0),0) wins,
      COUNT(DISTINCT CASE WHEN b.points>0 AND b.paid=0 THEN b.player END) waiting,
      COALESCE(SUM(b.points),0) points, COALESCE(SUM(b.points*b.paid),0) issued,
      COALESCE(SUM(b.points*(1-b.paid)),0) unpaid
      FROM rounds r LEFT JOIN bets b ON r.id=b.roundId
      WHERE r.stage='done' AND r.day BETWEEN ? AND ?`).get(start,end||'9999-12-31')
    // 已标记积分中，区分待转、已标记但冲突、其余已结记录。待转中不重复计算冲突。
    const range=[start,end||'9999-12-31']
    stats.transferring=this.sql(`SELECT COALESCE(SUM(b.points),0) n FROM transfers t
      JOIN payouts p ON p.batch=t.batch JOIN bets b ON b.id=p.betId AND b.version=p.version
      JOIN rounds r ON r.id=b.roundId LEFT JOIN reward_jobs j ON j.betId=b.id
      WHERE t.finished IS NULL AND j.state IS NOT 'review' AND r.day BETWEEN ? AND ?`).get(...range).n
    stats.disputed=this.sql(`SELECT COALESCE(SUM(b.points),0) n FROM reward_jobs j
      JOIN bets b ON b.id=j.betId JOIN rounds r ON r.id=b.roundId
      WHERE j.state='review' AND b.paid=1 AND r.day BETWEEN ? AND ?`).get(...range).n
    if (this.summaries.size>=16) this.summaries.clear()
    this.summaries.set(key,stats)
    return stats
  }
  // 只核对仍然有效的标记。部分撤销或核实后，旧收据整批失效，剩余项仍可逐局核对。
  unfinished(device=null) {
    const rows=this.sql(`SELECT t.id,t.marked,substr(t.device,1,6) device,r.day,b.player,r.seq,b.points,
      j.state='review' blocked FROM transfers t JOIN payouts p ON p.batch=t.batch
      JOIN bets b ON b.id=p.betId AND b.version=p.version JOIN rounds r ON r.id=b.roundId
      LEFT JOIN reward_jobs j ON j.betId=b.id
      WHERE t.finished IS NULL AND b.paid=1 AND (? IS NULL OR t.device=?)
      ORDER BY t.marked,t.id,r.seq DESC`).all(device,device)
    return [...Map.groupBy(rows,r=>r.id).values()].map(group=>{
      const {id,marked,device,day,player}=group[0]
      return {id,marked,device,day,player,blocked:group.some(r=>r.blocked),
        total:group.reduce((n,r)=>n+r.points,0),entries:group.map(({seq,points})=>({seq,points}))}
    })
  }
  finishTransfer({id,total},device,role) {
    requireThat(Number.isSafeInteger(id) && Number.isSafeInteger(total),'请核对转分批次')
    return this.write(()=>{
      const row=this.sql('SELECT device,finished FROM transfers WHERE id=?').get(id)
      requireThat(row && (role==='A' || row.device===device),'无权处理该批次',403)
      if (row.finished!==null) return
      const batch=this.unfinished(row.device).find(t=>t.id===id)
      requireThat(batch && !batch.blocked && batch.total===total,'批次已变更或存在冲突，请暂停转分并核对',409)
      this.sql('UPDATE transfers SET finished=?,closedBy=? WHERE id=?').run(this.clock(),device,id)
      this.summaries.clear()
      this.rewards.changed()
    })
  }
  // 对账只读，不自动修复现场记录。以最近一条日志为准，不能漏掉未中奖却有日志的情况。
  reconcile() {
    return this.sql(`SELECT r.day,r.seq FROM rounds r JOIN bets b ON b.roundId=r.id
      LEFT JOIN payouts p ON p.id=(SELECT MAX(id) FROM payouts WHERE betId=b.id)
      LEFT JOIN reward_jobs j ON j.betId=b.id
      WHERE r.stage='done' GROUP BY r.id
      HAVING SUM(b.points)<>SUM(b.points*COALESCE(p.newStatus,0))+SUM(b.points*(1-b.paid))
        OR MAX(b.points IS NULL OR b.version<>COALESCE(p.version,0)
          OR b.paid<>COALESCE(p.newStatus,0) OR (b.points=0 AND p.id IS NOT NULL)
          OR (b.paid=1 AND b.paidAt<>p.time)
          OR (j.state='review' AND j.reason='conflict')
          OR (j.state IS NOT NULL AND j.state<>'manual' AND
            (j.roundId<>r.id OR (j.state='confirmed')<>b.paid OR j.confirmedAt IS NOT b.paidAt
              OR (b.paid AND (p.batch<>j.ref OR p.method NOT IN ('auto','verified'))))))
      ORDER BY r.id`).all()
  }
  pending(player,day) {
    // 所选日期的全量待派明细不受历史列表分页、局号或派发状态过滤影响。
    return this.sql(`SELECT b.id,b.version,b.player,b.points,r.seq,r.day,NULLIF(j.state,'manual') delivery FROM bets b
      JOIN rounds r ON b.roundId=r.id LEFT JOIN reward_jobs j ON j.betId=b.id
      WHERE b.player=? AND r.day=? AND r.stage='done'
      AND b.points>0 AND b.paid=0 ORDER BY r.seq DESC`).all(player,day)
  }
  history({day='',player,seq,status,before,track,trackDay},device) {
    const today=localDay(this.clock())
    if (day==='today') day=today
    requireThat(!before || (Number.isSafeInteger(Number(before)) && Number(before)>0),'分页无效')
    requireThat(!day || validDay(day),'日期无效')
    requireThat(!track || (playerNumber(track) && validDay(trackDay)),'待派查询无效')
    requireThat(!seq || (/^\d{1,8}$/.test(seq) && Number(seq)>0),'局号无效')
    requireThat(!player || playerNumber(player),'玩家编号无效')
    requireThat(!status || ['unpaid','paid','won','no-win'].includes(status),'开奖或派发状态无效')
    const days=this.sql("SELECT DISTINCT day FROM rounds WHERE stage='done' ORDER BY day DESC").all().map(r=>r.day)
    const values = day ? [day] : []
    let where = "r.stage='done'" + (day?' AND r.day=?':'')
    // 用上页最后一局的 ID 翻页。新增开奖不会挤动后续页。
    if (before) { where+=' AND r.id<?'; values.push(Number(before)) }
    if (seq) { where+=' AND r.seq=?'; values.push(Number(seq)) }
    let filter = ''
    const params = []
    if (player) { filter+=' AND b.player=?'; params.push(playerNumber(player)) }
    if (status==='no-win') where+=' AND NOT EXISTS (SELECT 1 FROM bets w WHERE w.roundId=r.id AND w.points>0)'
    else if (status) filter+=' AND b.points>0'
    if (status==='paid' || status==='unpaid') { filter+=' AND b.paid=?'; params.push(Number(status==='paid')) }
    if (filter) where+=' AND EXISTS (SELECT 1 FROM bets b WHERE b.roundId=r.id'+filter+')'
    const rounds = this.sql(`SELECT ${view} FROM rounds r WHERE ${where} ORDER BY id DESC LIMIT ?`)
      .all(...values,...params,pageSize+1)
    const more = rounds.length>pageSize
    if (more) rounds.pop()
    const ids = rounds.map(r=>r.id)
    const bets = this.sql(`SELECT b.roundId,b.id,b.player,b.position,b.points,b.paid,b.version,
      NULLIF(j.state,'manual') delivery,
      CASE WHEN b.paid THEN (SELECT t.id FROM payouts p JOIN transfers t ON t.batch=p.batch
        WHERE p.betId=b.id AND p.version=b.version AND t.finished IS NULL) END transfer
      FROM bets b LEFT JOIN reward_jobs j ON j.betId=b.id
      WHERE b.roundId IN (SELECT value FROM json_each(?)) ${filter} ORDER BY points DESC,player`)
      .all(JSON.stringify(ids),...params)
    const grouped = Map.groupBy(bets,b=>b.roundId)
    for (const round of rounds) round.bets = grouped.get(round.id) ?? []
    const unpaid=player ? this.pending(playerNumber(player),day||today)
      : track ? this.pending(playerNumber(track),trackDay) : undefined
    const pending=unpaid?.filter(b=>!b.delivery)
    const held=unpaid?.filter(b=>b.delivery)
    const {mode,version:modeVersion}=this.rewards.control()
    return {today,days,rounds,more,pending,held,mode,modeVersion,unfinished:device?this.unfinished(device):[]}
  }
  // 只用本次请求对应的日志核实超时结果，不能把别台设备的成功当成本次成功。
  receipt(batch) {
    const entries=this.sql(`SELECT b.player,r.day,r.seq,b.points,p.newStatus AS paid,
      b.version=p.version AS current,j.state='review' blocked,t.id transfer,t.finished
      FROM payouts p JOIN bets b ON b.id=p.betId LEFT JOIN reward_jobs j ON j.betId=b.id
      LEFT JOIN transfers t ON t.batch=p.batch
      JOIN rounds r ON r.id=b.roundId WHERE p.batch=? ORDER BY r.seq DESC`).all(batch)
    if (!entries.length) return null
    const {player,day,paid,transfer,finished}=entries[0]
    const blocked=entries.some(e=>e.blocked)
    const {remaining}=this.sql(`SELECT COALESCE(SUM(b.points),0) remaining
      FROM bets b JOIN rounds r ON b.roundId=r.id LEFT JOIN reward_jobs j ON j.betId=b.id
      WHERE b.player=? AND r.day=? AND b.paid=0 AND (j.state IS NULL OR j.state='manual')`).get(player,day)
    return {player,day,remaining,paid:!!paid,transfer,finished,blocked,
      current:!blocked && finished===null && entries.every(e=>e.current),
      total:entries.reduce((n,e)=>n+e.points,0),entries:entries.map(({seq,points})=>({seq,points}))}
  }
  payout({entries,paid,confirmed,player,day,today,modeVersion},batch,role='A',device='local') {
    requireThat(role==='A' || (role==='B' && paid===true),'无权取消派发标记',403)
    requireThat(Array.isArray(entries) && entries.length && entries.every(e=>e &&
      Number.isSafeInteger(e.id) && Number.isSafeInteger(e.version)),'请选择奖励记录')
    requireThat(typeof paid==='boolean' && (paid || (confirmed===true && entries.length===1)),'请再次确认取消标记')
    requireThat(new Set(entries.map(e=>e.id)).size===entries.length,'不能重复选择同一笔奖励')
    return this.write(() => {
      const now = this.clock()
      if (modeVersion!==undefined) requireThat(modeVersion===this.rewards.control().version,'派发模式已变化，请重新核对',409)
      if (today) requireThat(day===localDay(now),'已跨日，请重新选择开奖日期',409)
      const get = this.sql(`SELECT b.*,r.day,j.state FROM bets b JOIN rounds r ON r.id=b.roundId
        LEFT JOIN reward_jobs j ON j.betId=b.id WHERE b.id=? AND r.stage='done'`)
      for (const item of entries) {
        const bet = get.get(item.id)
        requireThat(bet && bet.points>0,'只可标记已中奖记录')
        requireThat(!bet.state || bet.state==='manual','自动派发记录不可手动标记或取消，请核对最新状态',409)
        requireThat(player===undefined || player===bet.player,'批量标记仅限同一玩家')
        requireThat(bet.version===item.version && bet.paid!==Number(paid),conflict,409)
        player = bet.player
        day ??= bet.day
        requireThat(day===bet.day,'一次只能处理同一开奖日的奖励',409)
        this.mark(item.id,bet.paid,paid,now,role,!paid?'cancel':entries.length===1?'single':'batch',batch)
      }
      if (paid) this.sql('INSERT INTO transfers(batch,device,marked) VALUES(?,?,?)').run(batch,device,now)
      return this.receipt(batch)
    })
  }
  // 在调用方的事务内同时更新状态和日志，自动核实和人工操作使用同一版本规则。
  mark(id,old,paid,time,role,method,batch) {
    const bet=this.sql('UPDATE bets SET paid=?,paidAt=?,version=version+1 WHERE id=? AND paid=? RETURNING version')
      .get(Number(paid),paid?time:null,id,old)
    requireThat(bet,'派发状态已改变，请重新核对',409)
    this.sql(`INSERT INTO payouts(betId,time,role,method,oldStatus,newStatus,batch,version)
      VALUES(?,?,?,?,?,?,?,?)`).run(id,time,role,method,old,Number(paid),batch,bet.version)
    this.summaries.clear()
  }
  audit(id) {
    return this.sql(`SELECT time,role,method,oldStatus,newStatus,version,substr(device,1,6) device,
      finished,substr(closedBy,1,6) closedBy FROM payouts LEFT JOIN transfers USING(batch)
      WHERE betId=? ORDER BY version DESC`).all(id)
  }
}
