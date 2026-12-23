import {playerNumber,describe} from './rules.js'
import {mountBoard} from './board.js'
import {loginView,shell,currentView,heading,renderEntry,icon,button,preview,betList,playerForm} from './ui.js'
import {historyPage,statsPage} from './history.js'

const $ = s => document.querySelector(s)
const app = $('#app')
const modal = $('#modal')
const toast = $('#toast')
const channel = 'BroadcastChannel' in window ? new BroadcastChannel('df3-session') : null
let role, device, page, current, views, last, editing, outcome, entryBoard
let tag='', busy=false, pending=null, offline=false, timer
let accept=null, pressedInDialog=false
let socket, retry, expiry, lastSync=0, lostAt=0, until=0, queued=false, uncertain=null
const titles={current:'本局操作',history:'历史与派奖',stats:'数据统计'}
const time=ms=>new Date(ms+28800000).toISOString().slice(11,19)

function notify(text='') {
  clearTimeout(timer)
  toast.textContent=text
  toast.classList.toggle('show',Boolean(text))
  if (text) timer=setTimeout(()=>notify(),3000)
}
function dialog(title,html,confirm=null,callback=null,danger=false) {
  pressedInDialog=false
  accept=callback
  modal.innerHTML=`<div class="row"><h2 id="modal-title">${title}</h2><button class="icon-btn" aria-label="关闭" data-act="dismiss">${icon('close')}</button></div>
    ${html}${confirm?`<div class="dialog-actions">${button('dismiss','返回','soft')}${button('accept',confirm,danger?'destructive':'primary')}</div>`:''}`
  modal.showModal()
}
// 手指在画布上松开后，浏览器可能把同一次触摸的 click 派给新弹窗。
// 必须在弹窗内重新按下才能点按钮，键盘和辅助技术触发的点击仍然有效。
modal.onpointerdown=()=>{ pressedInDialog=true }
modal.addEventListener('click',e=>{
  if (e.detail && !pressedInDialog) {
    e.preventDefault()
    e.stopPropagation()
  }
},true)
function closeDialog() {
  views?.history.dismiss()
  accept=null
  modal.close()
  modal.replaceChildren()
}
function cancelPick() {
  closeDialog()
  editing=last=null
  updateEntry()
}
function dismiss() {
  if ($('#player-form')) cancelPick()
  else closeDialog()
}
modal.oncancel=e=>{e.preventDefault(); if (!busy) dismiss()}
async function api(url,data,etag='') {
  const headers={}
  const opts={headers,signal:AbortSignal.timeout(9000),cache:'no-store'}
  if (data) {
    opts.method='POST'
    opts.body=JSON.stringify(data)
    if (url==='round' && data.action==='save') opts.keepalive=true
    headers['Content-Type']='application/json'
    headers['X-DF3']='1'
  }
  if (etag) headers['If-None-Match']=etag
  const res = await fetch('/api/'+url,opts)
  if (res.status===304) return null
  const value=await res.json()
  if (!res.ok) throw Object.assign(new Error(value.error),{status:res.status})
  return {value,etag:res.headers.get('etag')}
}
function resetPage() {
  notify()
  closeDialog()
  accept=last=editing=outcome=current=pending=entryBoard=null
  tag=''
  document.body.classList.remove('has-batch')
  window.scrollTo(0,0)
}
function login(message='') {
  alertRead=null
  role=page=views=uncertain=null
  offline=false
  queued=false
  lostAt=lastSync=0
  clearTimeout(retry)
  clearTimeout(expiry)
  socket?.close()
  socket=null
  sessionStorage.removeItem('df3-payout')
  resetPage()
  document.title='工作人员登录 · DF3'
  app.innerHTML=loginView()
  $('#error').textContent=message
  $('#login').onsubmit=async e=>{
    e.preventDefault()
    if (busy) return
    const submit=e.target.querySelector('[type=submit]')
    busy=submit.disabled=true
    $('#error').textContent=''
    try {
      const {value}=await api('login',{code:$('#code').value})
      channel?.postMessage('session')
      startSession(value)
    } catch (err) {
      if ($('#error')) $('#error').textContent=err.status?err.message:'连接失败，请检查网络后重试'
    } finally { busy=submit.disabled=false; drain() }
  }
}
function startSession(session) {
  role=session.role
  device=session.device
  until=session.until
  const helpers={admin:role==='A',api,refresh,write,canWrite,dialog,closeDialog,notify}
  views={history:historyPage(helpers),stats:statsPage(helpers)}
  const hash=location.hash.slice(1)
  const initial=views.history.hasRequest()?'history':'current'
  enter(role==='B'?'history':Object.hasOwn(titles,hash)?hash:initial)
  connect()
}
function enter(view) {
  if (role!=='A' && view!=='history') return
  if (page==='history' && $('#results')) views.history.snapshot()
  page=view
  resetPage()
  history.replaceState(null,'','#'+page)
  document.title=titles[page]+' · DF3'
  app.innerHTML=shell(role,page)
  views[page]?.mount()
  checkExpiry()
  if (role) refresh(true)
  watchAlerts()
}

// 主控在任一页都可看到异常。独立读取，不重置正在登记的画布或对话框。
function displayAlerts({mode,alerts}) {
  const el=$('#alarm')
  if (!el) return
  if (mode) $('#mode').textContent=mode==='auto'?' · 自动':' · 手动'
  const text=alerts.length?'⚠ '+alerts[0]+(alerts.length>1?' 等 '+alerts.length+' 项':''):''
  if (el.querySelector('span').textContent!==text) el.querySelector('span').textContent=text
  el.hidden=!text
}
let alertRead
async function watchAlerts() {
  if (role!=='A' || document.hidden || page==='stats') return
  const read=alertRead=api('alerts')
  try {
    const {value}=await read
    if (read===alertRead && page!=='stats') displayAlerts(value)
  } catch (err) {
    if (read!==alertRead || role!=='A' || page==='stats') return
    if (err.status===401) return failed(err)
    displayAlerts({alerts:['派发状态暂时无法获取']})
  } finally { if (alertRead===read) alertRead=null }
}
function checkExpiry() {
  clearTimeout(expiry)
  const remaining=until-Date.now()
  if (remaining<=0) return login('登录已到期，请重新登录')
  const warning=remaining<=15*60000
  $('#expiry').hidden=!warning
  if (warning) $('#expiry').textContent='登录将于 '+time(until)+' 到期，请及时重新登录'
  expiry=setTimeout(checkExpiry,warning?remaining:remaining-15*60000)
}
function network(lost) {
  if (!role) return
  offline=lost
  if (lost) lostAt ||= Date.now()
  else { lastSync=Date.now(); lostAt=0 }
  const label=lost?'已离线':socket?.readyState===1?'实时同步':'定时同步'
  $('#sync').textContent=label
  $('#sync').dataset.transport=lost?'offline':socket?.readyState===1?'live':'poll'
  $('#sync').classList.toggle('offline',lost)
  $('#sync').title=label+' · 上次同步 '+(lastSync?time(lastSync):'暂无')
  $('#network').hidden=!lost
  if (page==='history') {
    $('#transfer').classList.toggle('offline',lost)
    const button=$('[data-act=batch]')
    if (button) button.disabled=lost
  }
  if (lost) $('#network').textContent='连接中断，数据可能已过期。暂停操作与转分。上次同步 '+(lastSync?time(lastSync):'暂无')
}
// WebSocket 只触发重查。收到通知时若正在保存，先等响应再合并刷新。
function invalidate() {
  if (!role || document.hidden) return
  if (busy || pending) queued=true
  else refresh()
}
function drain() {
  if (queued && !busy && !pending) {queued=false;invalidate()}
}
function connect() {
  clearTimeout(retry)
  socket?.close()
  if (!role) return
  try {
    socket=new WebSocket((location.protocol==='https:'?'wss://':'ws://')+location.host+'/ws')
  } catch {
    // 浏览器策略禁用实时连接时，仍可通过 HTTP 定时查询。
    socket=null
    return
  }
  const ws=socket
  ws.onopen=()=>{if(socket===ws) invalidate()}
  ws.onmessage=({data})=>{
    if (socket!==ws) return
    if (data==='payout' || data==='draw') watchAlerts()
    if (data==='day' || data==='draw' || (page==='current'?data==='round':data==='payout')) invalidate()
  }
  ws.onclose=e=>{
    if (socket!==ws || !role) return
    socket=null
    if (e.code===4001) return init()
    retry=setTimeout(connect,3500)
    invalidate()
  }
}
function failed(err) {
  if (err.status===401 || err.status===403) return login('登录已失效，请重新登录')
  if (!err.status || err.status>=500) {
    network(true)
    notify('连接异常，请在恢复后核对最新记录')
  } else notify(err.message)
}
async function refresh(force=false) {
  if (!role || (!force && (pending || busy || document.hidden))) return
  // 只有最近一次请求可更新画面，切页、重新查询或写入时忽略旧响应。
  if (busy) { queued=true;return }
  const path=page==='current'?'current':views[page].path()
  const request=pending=api(path,null,force?'':tag)
  try {
    const res=await request
    if (request!==pending) return
    if (page==='history' && views.history.hasRequest()) {
      await views.history.recover()
      if (request!==pending) return
    }
    network(false)
    if (!res) return
    tag=res.etag
    if (page==='current') {
      if (uncertain) {
        const {action,cursor,player,position,outcome}=uncertain
        const {round,bets}=res.value
        const match=action==='save'?bets.some(b=>b.player===player && b.position===position)
          :action==='draw'?round?.outcome===outcome && String(round.id)===cursor.split('.')[0]:false
        const unchanged=cursor===res.value.cursor
        uncertain=null
        notify(unchanged?'本次操作未保存，请核对后重试':match?'已核对，服务器记录与本次提交一致':'已重新同步，请核对最新局次')
      }
      if (current?.cursor===res.value.cursor) {
        if (current.today===res.value.today) return
        // 仅跨日时更新预览局号，保留正在填写的编号、下注位置和待确认的落号。
        current=res.value
        if (current.round) $('.round-head').outerHTML=heading(current.round,current.bets)
        else drawCurrent()
        return
      }
      if (current) {
        closeDialog()
        editing=last=null
        if (!toast.textContent) notify('本局记录已更新，请重新核对')
      }
      current=res.value
      drawCurrent()
    } else {
      if (page==='stats') displayAlerts(res.value.rewards)
      views[page].update(res.value)
    }
  } catch (err) {
    if (request===pending) failed(err)
  } finally {
    if (pending===request) pending=null
    drain()
  }
}
function canWrite(path='round') {
  if (offline) notify('请等待网络恢复并核对记录')
  return !offline && !busy && !!role && (role==='A' || path==='payout' || path==='transfer')
}
async function write(path,data,success) {
  if (!canWrite(path)) return
  notify()
  busy=app.inert=true
  app.setAttribute('aria-busy','true')
  const request=pending=api(path,data)
  const indicate=setTimeout(()=>{ if (request===pending) $('#sync').textContent='保存中' },300)
  try {
    const {value,etag}=await request
    if (request!==pending) return
    tag=etag||''
    network(false)
    app.inert=false
    await success(value)
  } catch (err) {
    if (request!==pending) return
    tag=''
    if (path==='round' && (!err.status || err.status>=500)) uncertain=data
    if (path==='round' && !$('#player-form')) entryBoard?.highlight(null)
    failed(err)
    if (role) queued=true
  } finally {
    if (pending===request) pending=null
    clearTimeout(indicate)
    if (role && !offline && $('#sync').textContent==='保存中') $('#sync').textContent='已同步'
    busy=app.inert=false
    app.removeAttribute('aria-busy')
    if (role && (path==='payout' || path==='transfer')) queued=true
    drain()
  }
}
function operate(action,extra={}) {
  if (!current) return
  const prior=current.round?.stage
  return write('round',{action,cursor:current.cursor,delta:true,...extra},value=>{
    const {change,...state}=value
    if (change) {
      const bets=current.bets
      const i=bets.findIndex(b=>b.id===change.id)
      if (change.removed) bets.splice(i,1)
      else if (i<0) bets.push(change)
      else bets[i]=change
      state.bets=bets
    }
    if (state.today!==current.today) entryBoard=null
    current=state
    if (action==='save') closeDialog()
    last=action==='save'?change?.id:null
    editing=null
    drawCurrent()
    if (action==='undo') notify('已撤销登记')
    if (action==='undo-all') notify('已撤销本局全部 '+extra.count+' 笔下注')
    if (prior!==current.round.stage) window.scrollTo(0,0)
  })
}
// 选择筹码只打开本地表单，提交时才写入本局。
function pick(position) {
  if (!canWrite()) return false
  const cursor=current.cursor
  const touch=matchMedia('(pointer: coarse), (max-width: 740px)').matches
  entryBoard.highlight(position,'selected')
  dialog(editing?'修改下注':'登记下注',playerForm(position,editing,touch))
  const form=$('#player-form'), input=$('#player'), note=$('#player-note')
  const submit=form.querySelector('[type=submit]')
  input.value=editing?.draft ?? editing?.player ?? ''
  let replace=!!input.value
  function hint(error='') {
    const num=playerNumber(input.value)
    note.classList.toggle('warning',!!error)
    note.textContent=error || (num?'将登记为 '+num:'输入 1 至 3 位数字')
  }
  function key(k) {
    if (k==='清空') input.value=''
    else if (k==='退格') input.value=input.value.slice(0,-1)
    else {
      if (!replace && input.value.length>=3) {
        submit.disabled=true
        return hint('编号最多 3 位，请退格后修改')
      }
      input.value=(replace?'':input.value)+k
    }
    submit.disabled=false
    replace=false
    hint()
  }
  hint()
  if (touch) {
    form.querySelector('.keypad').onclick=e=>{
      const digit=e.target.dataset.digit
      if (digit && !busy) key(digit)
    }
    form.onkeydown=e=>{
      if (busy || e.ctrlKey || e.altKey || e.metaKey) return
      if (/^\d$/.test(e.key) || e.key==='Backspace') {
        e.preventDefault()
        key(e.key==='Backspace'?'退格':e.key)
      }
    }
    input.focus({preventScroll:true})
  } else {
    input.select()
    input.oninput=()=>hint(input.value && !playerNumber(input.value)?'编号限 1 至 3 位数字':'')
  }
  form.onsubmit=async e=>{
    e.preventDefault()
    if (busy || submit.disabled) return
    if (offline) return hint('连接中断，请在恢复后重试')
    const player=playerNumber(input.value)
    if (!player) { hint('请输入 1 至 3 位数字编号'); input.select(); return }
    const prior=current.bets.find(b=>b.player===player && b.id!==editing?.id)
    if (prior) {
      hint(player+' 已登记 · '+describe(prior.position))
      replace=true
      input.select()
      return
    }
    entryBoard.highlight(position,'saving')
    form.inert=true
    submit.textContent='提交中…'
    await operate('save',{position,player,id:editing?.id,cursor})
    if (form.isConnected) {
      form.inert=false
      submit.textContent='重新提交'
      entryBoard.highlight(position,'selected')
      hint('未确认保存，请核对网络后重试')
    }
  }
  return true
}
function updateEntry(groups) {
  if (groups) entryBoard.setCounts(groups)
  const shown=renderEntry(current.bets,last,editing)
  entryBoard.highlight(shown?.position,editing?'edit':shown?'saved':'idle')
}
function drawCurrent() {
  outcome=null
  const stage=current.round?.stage
  const groups=new Map()
  if (stage==='open' || stage==='review') for (const {position,player} of current.bets) {
    if (!groups.has(position)) groups.set(position,[])
    groups.get(position).push(player)
  }
  if (stage==='open' && entryBoard) return updateEntry(groups)
  entryBoard=null
  $('#main').innerHTML=currentView(current,groups)
  if (stage==='open') {
    entryBoard=mountBoard($('.board'),{select:pick,message:notify})
    updateEntry(groups)
  } else if (stage==='review') {
    mountBoard($('.board'),{review:groups})
    // 手机上两个按钮位置接近，防止连点“提交核对”直接封盘。
    const lock=$('[data-act=lock]')
    lock.disabled=true
    setTimeout(()=>{ lock.disabled=false },450)
  }
}

async function logout() {
  try {
    await api('logout',{})
    history.replaceState(null,'',location.pathname)
    channel?.postMessage('logout')
    login()
  } catch { notify('退出失败，请检查网络后重试') }
}
document.addEventListener('click',async e=>{
  if (busy) return
  const target=e.target.closest('button')
  if (!target || target.disabled) return
  const action=target.dataset.act
  const key=Number(target.dataset.id)
  if (target.dataset.outcome) {
    if (!canWrite()) return
    outcome=target.dataset.outcome
    for (const b of document.querySelectorAll('[data-outcome]')) b.setAttribute('aria-pressed',String(b===target))
    $('#preview').innerHTML=preview(outcome)
    $('[data-act=draw]').disabled=false
    return
  }
  switch(action) {
    case 'eye': {
      const code=$('#code')
      const visible=code.type==='text'
      code.type=visible?'password':'text'
      target.setAttribute('aria-label',visible?'显示编号':'隐藏编号')
      target.innerHTML=icon(visible?'eye':'hide')
      break
    }
    case 'logout': dialog('退出登录？','<p>已保存的记录将保留在服务器。</p>','退出登录',logout); break
    case 'dismiss': dismiss(); break
    case 'accept': {
      const confirm=accept
      accept=null
      modal.close()
      confirm?.()
      break
    }
    case 'connection':
      dialog('同步与登录',`<p>${$('#sync').textContent} · 上次同步 ${lastSync?time(lastSync):'暂无'}</p>
        <p>设备 ${device} · 登录到期时间 ${time(until)}（UTC+8）</p>${offline?'<p>已断线 '+Math.floor((Date.now()-lostAt)/1000)+' 秒，请暂停操作。</p>':''}`)
      break
    case 'alarm':
      if (role==='A') {
        if (page!=='stats') enter('stats')
        else refresh(true)
        window.scrollTo(0,0)
      }
      break
    case 'current': case 'history': case 'stats': if (page!==action) enter(action); break
    case 'start': case 'resume': case 'lock': operate(action); break
    case 'review': operate('review'); break
    case 'records': dialog('本局登记 · '+current.bets.length+' 人',betList(current.bets)); break
    case 'undo': modal.close(); operate('undo',{id:key}); break
    case 'undo-all': {
      const {round,bets,cursor}=current
      const count=bets.length
      dialog('撤销本局全部下注？',
        '<p>第 '+round.seq+' 局共 <b>'+count+' 笔</b>下注。撤销后可在本局重新登记，其他局次不受影响。</p>'+
        '<p class="warning">已撤销的记录无法恢复。</p>',
        '确认全部撤销',()=>operate('undo-all',{cursor,count,confirmed:true}),true)
      break
    }
    case 'edit':
      editing={...current.bets.find(b=>b.id===key)}
      closeDialog()
      if (!pick(editing.position)) editing=null
      break
    case 'repick':
      editing.draft=$('#player').value
      closeDialog()
      updateEntry()
      break
    case 'cancel-edit': cancelPick(); break
    case 'draw':
      if (outcome) dialog('确认本局落号',preview(outcome)+'<p class="warning">确认后任何人都无法更改落号。</p>','确认开奖',()=>operate('draw',{outcome}))
      break
    case 'refresh': refresh(true); break
    default:
      try { await views?.[page]?.action(action,key) } catch (err) { failed(err) }
  }
})
async function init() {
  try {
    const {value}=await api('session')
    startSession(value)
  } catch (err) { login(err.status===401?'':'无法连接服务器，请重试') }
}
if (channel) channel.onmessage=()=>init()
window.addEventListener('pageshow',e=>{ if (e.persisted) init() })
document.addEventListener('visibilitychange',()=>{ if (!document.hidden && role) {checkExpiry();invalidate();watchAlerts()} })
window.addEventListener('offline',()=>network(true))
window.addEventListener('online',invalidate)
// 即使没有新消息，轮询中断、长时间未确认也须在下一次检查时出现。
setInterval(()=>{
  if (role!=='A' || document.hidden) return
  if (page==='stats') refresh()
  else if (!alertRead && !offline) watchAlerts()
},5000)
// 保持低频兜底，以便检测静默断线和没有开奖通知的午夜换日。
setInterval(()=>{
  if (!role || document.hidden) return
  const now=Date.now()
  const midnight=Math.floor((lastSync+28800000)/86400000)!==Math.floor((now+28800000)/86400000)
  const receipt=page==='history' && views.history.hasRequest()
  if (offline || socket?.readyState!==1 || midnight || now-lastSync>(receipt?5000:30000)) refresh()
},2000)
init()
