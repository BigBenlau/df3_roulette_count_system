import {tone,describe,resultText,numbers,positions,rewards,kindNames} from './rules.js'

export const icon = (name,size=20)=>`<svg class="icon" width="${size}" height="${size}" aria-hidden="true"><use href="/icons.svg#${name}"></use></svg>`
export const button = (action,text,cls='primary',attrs='')=>`<button class="btn ${cls}" data-act="${action}" ${attrs}>${text}</button>`
const brand = '<div class="brand"><img width="36" height="36" src="/brand.svg" alt=""><b>DF3</b><span>转盘计分台</span></div>'
const timeText = (ms,day=false) => new Date(ms+28800000).toISOString().slice(day?0:11,19).replace('T',' ')
const date = day => day.replaceAll('-','.')
const tag = (text,color='') => `<span class="tag ${color}">${text}</span>`
const permission = role => role==='system'?'积分系统':role==='A'?'主控':'查询与派奖'
const ball = n => `<span class="ball ${tone(n)}">${n}</span>`
const id = num => `<strong class="mono">${num}</strong>`
const pts = points => `<b class="points">${points} 分</b>`
const noWin = '本局无人中奖，已计入开奖局数。'
const empty = (title,desc) => `<div class="empty">${icon('history',34)}<h3>${title}</h3><p>${desc}</p></div>`

const art = '<img class="art" src="/winter.jpg" width="608" height="896" alt="">'

export function loginView() {
  return `<main class="login-wrap"><section class="login-panel">
    <div class="poster">${brand}<div class="edition"><small>DOLL FESTIVAL 03</small><strong>冬日相见</strong>
      <span>12.26 <i></i> 12.27</span><small>2026 · 深圳观澜</small></div>${art}</div>
    <form id="login">
      <h1>工作人员登录</h1><p>请输入主办方提供的专属编号</p>
      <label for="code">工作人员编号</label>
      <div class="field">${icon('id',21)}<input id="code" type="password" placeholder="输入编号" autocomplete="off" autocapitalize="none" spellcheck="false" required>
        <button type="button" aria-label="显示编号" data-act="eye" class="icon-btn">${icon('eye')}</button>
      </div>
      <div id="error" role="alert"></div>
      <button class="btn primary" type="submit">登录 ${icon('arrow')}</button>
    </form></section></main>`
}
export function shell(role,page) {
  const admin = role==='A'
  return `<header><div class="top">${brand}
    ${admin?`<nav>
      <button data-act="current" aria-current="${page==='current'}">${icon('wheel')}本局操作</button>
      <button data-act="history" aria-current="${page==='history'}">${icon('history')}历史与派奖</button>
      <button data-act="stats" aria-current="${page==='stats'}">${icon('chart')}数据统计</button>
    </nav>`:''}
    <div class="account"><button class="online" data-act="connection" aria-label="查看同步和登录状态" id="sync">同步中</button>
      <span class="role">${permission(role)}${admin?'<span id="mode"></span>':''}</span>
      <button data-act="logout" class="icon-btn" title="退出登录" aria-label="退出登录">${icon('logout')}</button>
    </div></div></header>
    <div id="network" role="alert" hidden></div>
    ${admin?'<div id="alarm" role="alert" hidden><button data-act="alarm"><span></span><b>查看 ›</b></button></div>':''}
    <div id="expiry" role="status" hidden></div>
    <main id="main" class="workspace ${admin?'admin':'reader'}"><div class="loading">正在同步…</div></main>`
}

function rules() {
  const hints = {single:'含 0 和 00',split:'两格共边',corner:'四格交点',outside:'红黑、单双、大小'}
  return `<section class="panel rules"><div class="row"><h2>${icon('coin')}计分规则</h2><small>每人每局限 1 枚蓝莓币</small></div>
    <div class="rule-items">${Object.keys(rewards).map((kind,i)=>`<div><div class="sample s${i}"><i></i><i></i><i></i><i></i>${icon('coin',19)}</div>
      <div><b>${kindNames[kind]}</b> ${pts(rewards[kind])}<small>${hints[kind]}</small></div></div>`).join('')}</div>
    <p>0 和 00 只能分别押单号。命中奖励已含原币对应的 1 分，未命中得 0 分。</p></section>`
}
const stageName = {open:'登记中',review:'核对中',locked:'已封盘',done:'已开奖'}
export function heading(r,bets) {
  return `<div class="round-head row"><div class="line"><span class="date">${date(r.day)}</span><h1>第 ${r.seq} 局</h1>${tag(stageName[r.stage],r.stage==='done'?'ok':'pine')}</div>
    <span class="counts">${icon('users',17)}<span>${bets.length} 人</span></span></div>`
}
const editActions = bet => `<div class="line"><button class="link" data-act="edit" data-id="${bet.id}">${icon('edit',16)}修改</button>
<button class="link danger" data-act="undo" data-id="${bet.id}">撤销</button></div>`
export function betList(bets) {
  return `<div class="records">${[...bets].reverse().map(b=>`<div class="row">${id(b.player)}<span>${describe(b.position)}</span>${editActions(b)}</div>`).join('')}</div>
    <div class="records-footer row">${button('undo-all','全部撤销','link danger')}${button('dismiss','完成','soft')}</div>`
}
function registration() {
  return `<section class="panel registration picker">
    <div class="entry-top"><div class="recent" role="status"></div><p class="hint" aria-live="polite"></p></div>
    <div class="board"></div>
    <div class="row actions">${button('records',icon('list')+'登记记录 <span></span>','soft')}
    ${button('review','提交核对 '+icon('arrow'))}</div></section>`
}
export function playerForm(position,edit,touch) {
  const {kind,label,hits}=positions.get(position)
  const outside=kind==='outside'
  const detail=outside ? `<b class="outer-label">${label}${position==='low'?' 1–18':position==='high'?' 19–36':''}</b>` : hits.map(ball).join('')
  const keys=['1','2','3','4','5','6','7','8','9','清空','0','退格']
  return `<form id="player-form">
    <div class="chosen row"><div><small>下注位置</small><b>${kindNames[kind]}</b></div>
      <div class="line">${detail}</div></div>
    <div class="row player-line"><label for="player">玩家编号</label>
      <input id="player" placeholder="000–999" autocomplete="off" aria-describedby="player-note"
        ${touch?'readonly inputmode="none"':'inputmode="numeric" autofocus'}></div>
    <div id="player-note" role="status"></div>
    ${touch?`<div class="keypad">${keys.map(k=>`<button type="button" data-digit="${k}">${k}</button>`).join('')}</div>`:''}
    <div class="dialog-actions">${button('dismiss','取消','soft','type="button"')}
      ${edit?button('repick','重选位置','soft','type="button"'):''}
      <button class="btn primary" type="submit">${edit?'保存修改':'提交'}</button></div>
  </form>`
}
export function renderEntry(bets,last,edit) {
  const saved=bets.find(b=>b.id===last)
  const recent=saved ?? bets.at(-1)
  document.querySelector('.counts span').textContent=bets.length+' 人'
  document.querySelector('.recent').innerHTML=edit?
    `<span>为 ${id(edit.player)} 重选位置</span>${button('cancel-edit','取消修改','link')}`:
    recent?`${icon('check',15)}<span>已保存 ${id(recent.player)} · ${describe(recent.position)}</span>
      <button class="link" data-act="undo" data-id="${recent.id}">${icon('undo',16)}撤销</button>`:''
  const records=document.querySelector('[data-act=records]')
  records.querySelector('span').textContent='('+bets.length+')'
  records.disabled=document.querySelector('[data-act=review]').disabled=!bets.length || !!edit
  return edit || saved
}
function review(byPosition) {
  return `<section class="panel verify"><div class="row verify-head">
    <h2>核对下注</h2>
    <div id="verify-selection" role="status" aria-atomic="true">
      <span class="verify-hint">点人数标记查看玩家编号</span>
      <div class="verify-players" role="group" aria-label="玩家编号" hidden></div>
    </div>
    <button id="view-list" class="link" aria-pressed="false">清单 (${byPosition.size})</button></div>
    <div class="board"></div>
    <div class="groups">${[...positions.keys()].filter(k=>byPosition.has(k)).map(key=>`<button data-position="${key}" aria-pressed="false">
       <span class="row"><b>${describe(key)}</b>${tag(byPosition.get(key).length+' 人','pine')}</span>
       <span class="ids">${byPosition.get(key).map(id).join('')}</span></button>`).join('')}</div>
    <div class="row actions">${button('resume',icon('back')+'返回修改','soft')}${button('lock',icon('lock',18)+'确认封盘')}</div></section>`
}
function locked() {
  return `<section class="panel draw"><div class="row"><h2>选择实际落号</h2>${tag('可重新选择','pine')}</div>
    <p>小球停稳后选择号码。无效转动请在本局重转。</p>
    <div class="outcomes">${numbers.map(n=>`<button data-outcome="${n}" class="${tone(n)}" aria-pressed="false">${n}</button>`).join('')}</div>
    <div class="row actions"><div id="preview">尚未选择落号</div>${button('draw','确认开奖','primary','disabled')}</div>
    <p class="warning">开奖后无法更改落号，请确认无误后再开奖。</p></section>`
}
export const preview = n=>`<div class="line">${ball(n)} <b>${resultText(n)}</b></div>`
function finished(round,bets) {
  const won = bets.filter(b=>b.points>0).sort((a,b)=>b.points-a.points)
  return `<section class="panel completed"><div class="row result-banner">${preview(round.outcome)}
    <div><small>中奖 ${won.length} 人</small><h2>共 ${won.reduce((sum,b)=>sum+b.points,0)} 分</h2></div></div>
    <h2>${icon('award')}中奖名单</h2>
    ${won.length?won.map(b=>`<div class="row winner">${id(b.player)}<span>${describe(b.position)}</span>${pts(b.points)}</div>`).join(''):`<p class="empty">${noWin}</p>`}
    <div class="row actions">${button('history','历史与派奖','soft')}${button('start','开下一局 '+icon('arrow'))}</div></section>`
}
export function currentView({round:r,today,bets},groups) {
  if (!r) return `<section class="hero"><div><div class="line">${icon('calendar',17)} ${date(today)} · UTC+8</div>
    <h1>第 1 局 ${tag('待开局')}</h1><p>开局后，按放币顺序登记玩家和下注位置。</p>
    ${button('start','开始新局 '+icon('arrow'))}</div>${art}</section>${rules()}`
  const pane = {open:registration, review:()=>review(groups),locked,done:()=>finished(r,bets)}
  return heading(r,bets)+pane[r.stage]()
}

export function historyView() {
  return `<div class="row history-head"><h1>历史与派奖</h1><span id="auto-mode" class="tag ok" hidden>自动派发</span>${button('refresh',icon('refresh',16)+'刷新','link')}</div>
  <section class="panel find">
    <form id="filters" class="filters">
      <select name="day" aria-label="开奖日期"><option value="today">今天</option></select>
      <input name="player" inputmode="numeric" enterkeyhint="search" autocomplete="off" maxlength="3" placeholder="玩家编号" aria-label="玩家编号">
      <button type="submit" class="btn primary">查询</button>
      <details id="advanced"><summary>筛选历史 <small>仅影响历史明细</small>${icon('down',16)}</summary>
        <div class="line">
          <select name="status" aria-label="开奖与派发状态"><option value="">全部状态</option><option value="won">仅中奖</option>
            <option value="no-win">无人中奖</option><option value="unpaid">未派发</option><option value="paid">已标记</option></select>
          <input name="seq" inputmode="numeric" autocomplete="off" placeholder="局号" aria-label="局号">
          <button type="submit" class="btn soft">筛选</button>
          <button type="button" class="link" data-act="reset">重置</button>
        </div></details>
    </form>
  </section>
  <div id="unfinished"></div>
  <div id="balance" hidden></div>
  <div id="results"><div class="loading">正在查询…</div></div>
  <div id="batch" class="payout-bar" hidden></div>
  <section id="transfer" class="payout-bar" role="status" hidden></section>`
}

export const sum=entries=>entries.reduce((n,b)=>n+b.points,0)
const deliveryName={queued:'待交付',sent:'已交付',review:'待核对',confirmed:'已到账'}
export function balanceView(player,day,list,selected,held=[]) {
  return `<div class="balance panel">
    <div class="row"><b>玩家 ${id(player)} · 全部待派</b><small>${date(day)}</small></div>
    <div class="row amounts"><strong id="due">${sum(list)+sum(held)}<small> 分</small></strong>
      <span>本次手动 <b id="subtotal">${sum([...selected.values()])} 分</b></span></div>
    ${held.length?`<details class="held"><summary>自动处理 ${sum(held)} 分 · 暂不可手动转分 ${icon('down',16)}</summary>
      <div class="due-list">${held.map(b=>`<div class="row">第 ${b.seq} 局 <span>${deliveryName[b.delivery]}</span> ${pts(b.points)}</div>`).join('')}</div>
      </details><p>可手动派发 ${sum(list)} 分</p>`:''}
    ${list.length?`<div class="row"><b>待派明细 · ${list.length} 笔</b>
      <div class="line">${button('clear','清空','link')}${button('all','全选','link')}</div></div>
      <div class="due-list manual-list">${list.map(b=>`<label class="line reward">
      <input type="checkbox" data-id="${b.id}" ${selected.has(b.id)?'checked':''}>
      第 ${b.seq} 局 ${pts(b.points)}</label>`).join('')}</div>`:held.length?'':'<p>该玩家在所选日期没有待派奖励。</p>'}
    </div><div class="row list-title"><b>历史明细</b><small>每页最多 10 局</small></div>`
}
function breakdown(label) {
  return `<details class="breakdown"><summary>${label}${icon('down',16)}</summary>
    <div class="receipt"></div></details>`
}
export function payoutLines(day,entries) {
  return `<b>${date(day)} · ${entries.length} 笔</b>
    ${entries.map(b=>`<div class="row">第 ${b.seq} 局 ${pts(b.points)}</div>`).join('')}`
}
export function batchView(entries,player) {
  const first=entries[0]
  return `${breakdown(`<span>玩家 ${id(first.player)}<small>${date(first.day).slice(5)} · 已选 ${entries.length} 笔</small></span>`)}
    ${player?'':button('clear','清空','link')}
    ${button('batch','确认派发 '+sum(entries)+' 分')}`
}
export function transferView({player,entries,total,current,remaining,blocked},recovered=false) {
  const label=blocked?'入账冲突':current?icon('check',16)+'待转分':'标记已变更'
  return `<div class="row transfer-meta">
      ${breakdown(label+' '+entries.length+' 笔')}
      <small>剩余可手动派发 ${remaining} 分</small>
      <button class="icon-btn" data-act="dismiss-result" aria-label="收起派发结果">${icon('close',18)}</button>
    </div>
    <div class="row transfer-line"><b>玩家 ${id(player)}</b>
      ${current?`<span>本次应转 <strong>${total}</strong> 分</span>`:'<b>请暂停转分</b>'}
      ${current?button('next-player','已转分，下一位','soft'):''}
    </div>
    ${!current?'<p>请联系主控核对外部账本，勿重复转分。</p>':recovered?'<p>已找回记录，请先核对外部工具，勿重复转分。</p>':''}`
}

export function unfinishedView(list,admin=false) {
  if (!list.length) return ''
  return `<details class="unfinished"><summary>${admin?'全部设备':'本机'}待核实转分 · ${list.length} 批 ${icon('down',16)}</summary>
    <p>先核对外部账本，勿重复转分。若尚未到账，请联系主控核实。</p>
    <div class="records">${list.map(t=>`<div>
      <div class="row"><b>玩家 ${id(t.player)} · ${t.total} 分</b>
      ${t.blocked?tag('冲突，暂停转分','amber'):button('finish','核实已转分','soft',`data-id="${t.id}"`)}</div>
      <small>设备 ${t.device} · ${timeText(t.marked,true)} 标记</small>
      <details data-batch="${t.id}"><summary>${t.day} · ${t.entries.length} 笔明细 ${icon('down',16)}</summary>${payoutLines(t.day,t.entries)}</details>
    </div>`).join('')}</div></details>`
}

export function statsView() {
  return `<div class="row history-head"><h1>数据统计</h1>${button('refresh',icon('refresh',16)+'刷新','link')}</div>
    <section class="panel" id="stats">
    <form id="range">
      <select name="period" aria-label="统计日期"><option value="today">今天</option><option value="all">全部日期</option><option value="custom">自定义范围</option></select>
      <div class="range-fields" hidden><label>开始日期<input type="date" name="start" required></label>
        <label>结束日期<input type="date" name="end" required></label><button class="btn primary">统计</button></div>
    </form>
    <div id="metrics" aria-live="polite">正在统计…</div>
    <p>按 UTC+8 开奖日期统计，包含首尾两天及无人中奖的局次。独立玩家按整个区间去重。</p>
    <div class="row check-line">${button('check','核对本站记录','soft')}<small id="checked" role="status"></small></div>
    ${button('sessions','管理登录设备','link')}</section>`
}
export function renderStats({today,stats},period) {
  const metrics={rounds:'已开奖局数',entries:'参与人次',players:'独立玩家',wins:'中奖人次',points:'应发积分',settled:'已结积分',unpaid:'待派积分',waiting:'待派人数',transferring:'已标记待转积分',disputed:'已标记冲突积分'}
  stats={...stats,settled:stats.issued-stats.transferring-stats.disputed}
  const title=period.start==='today'?today:period.start?period.start+' 至 '+period.end:'全部日期'
  return `<b>${title}</b><div class="metrics">${Object.entries(metrics).map(([key,name])=>`<div><small>${name}</small><b>${stats[key]}</b></div>`).join('')}</div>`
}
function historyBet(b,admin,selection) {
  const paid=!!b.paid
  const checked=selection.has(b.id)
  const attr=`data-id="${b.id}"`
  return `<div class="bet ${checked?'selected':''}">
    <label class="bet-pick">
      ${paid?icon('check',20):b.delivery?icon('history',16):`<input type="checkbox" aria-label="选择玩家 ${b.player} 的 ${b.points} 分奖励" ${attr} ${checked?'checked':''}>`}
      ${id(b.player)}<span class="pos">${describe(b.position)}</span>${pts(b.points)}
    </label>
    <div class="status">${b.points ? tag(deliveryName[b.delivery] || (b.transfer?'待转分':paid?'已派发':'未派发'),paid && !b.transfer && b.delivery!=='review'?'ok':'amber'):tag('未命中')}
    ${b.version?`<button data-act="audit" ${attr} class="icon-btn" aria-label="查看派发记录" title="查看派发记录">${icon('history',16)}</button>`:''}</div>
    ${paid && !b.delivery && admin?button('cancel-paid','取消标记','link danger',attr):''}
  </div>`
}
export function historyResults(data,filters) {
  const filtered=filters.player || (filters.status && filters.status!=='no-win')
  const pager=filters.before || data.more ? `<div class="row">
    ${button('newer','上一页','soft',filters.before?'':'disabled')}
    ${button('older','下一页','soft',data.more?'':'disabled')}</div>` : ''
  if (!data.rounds.length) {
    if (filters.day==='today' && !filters.player && !filters.status && !filters.seq && !filters.before)
      return empty('今天暂无开奖记录','按 UTC+8 开奖日期统计，可切换日期查看往期记录。')
    return empty('没有匹配的记录','请调整筛选条件后重新查询。')+pager
  }
  return data.rounds.map(r=>{
    const wins=r.bets.filter(b=>b.points)
    const unpaid=wins.filter(b=>!b.paid).length
    const state=wins.some(b=>b.delivery==='review')?tag('待核对','amber'):unpaid?tag('待派 '+unpaid+' 人','amber')
      :wins.some(b=>b.transfer)?tag('待转分','amber'):wins.length?tag(filtered?'已派发':'已全部派发','ok'):tag(filtered?'未命中':'无人中奖')
    const time=(filters.day?'':date(r.day).slice(5)+' ')+timeText(r.finished).slice(0,5)
    return `<details class="panel history-round" data-round="${r.id}">
      <summary class="round-title">${ball(r.outcome)}
        <span class="round-meta"><b>第 ${r.seq} 局</b><small>${time} 开奖</small></span>
        <span class="right">${state}<small>${filtered?'匹配 '+r.bets.length+' 人':'中奖 '+wins.length+' / '+r.bets.length+' 人'}</small></span>
        ${icon('down',18)}</summary></details>`
  }).join('') + pager
}
export function roundDetail(r,admin,selection,player,filtered) {
  const wins=r.bets.filter(b=>b.points)
  const misses=r.bets.filter(b=>!b.points)
  return `<div class="round-detail"><small>${date(r.day)} · ${timeText(r.finished)} 开奖 · ${resultText(r.outcome)}</small>
    <div class="row winners-head"><b>${filtered?'筛选结果':'中奖名单'}</b>${pts(sum(wins))}</div>
    ${wins.length?wins.map(b=>historyBet(b,admin,selection)).join(''):`<p>${player?'该玩家本局未命中。':noWin}</p>`}
    ${misses.length?`<div class="misses"><b>未命中 ${misses.length} 人</b>
      ${misses.map(b=>`<div class="row miss">${id(b.player)} <span>${describe(b.position)}</span></div>`).join('')}</div>`:''}
  </div>`
}
export function cancelSummary(b) {
  return `<p>玩家 ${id(b.player)} · ${b.day} 第 ${b.seq} 局 · ${pts(b.points)}</p>
    <p class="warning">将恢复为“未派发”并保留操作记录，不会撤回已入账积分。</p>`
}
export function logView(b,logs) {
  const type={single:'逐笔标记',batch:'批量标记',cancel:'取消标记',auto:'自动入账确认',verified:'核实已到账'}
  return `<p>${b.day} · 第 ${b.seq} 局 · 玩家 ${b.player} · ${b.points} 分</p>
    <div class="records">${logs.map(l=>`<div><small>${timeText(l.time,true)} UTC+8</small><br>
    ${permission(l.role)} · ${type[l.method]}${l.device?' · 设备 '+l.device:''} · ${l.oldStatus?'已标记':'未派发'} → ${l.newStatus?'已标记':'未派发'}
    ${l.finished?`<br><small>${timeText(l.finished,true)} · 设备 ${l.closedBy} 核实批次</small>`:''}</div>`).join('')}</div>`
}
