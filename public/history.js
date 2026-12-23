import {deliveryPanel} from './delivery.js'
import {playerNumber} from './rules.js'
import {historyView,historyResults,roundDetail,logView,batchView,payoutLines,cancelSummary,
  sum,balanceView,transferView,statsView,renderStats} from './ui.js'

const $=s=>document.querySelector(s)
const first=map=>map.values().next().value
const key='df3-payout'

// 只在展开时渲染局次，避免逐次勾选时反复创建整天的明细。
function renderBar(box,html,day,entries) {
  const open=!!box.querySelector('details[open]')
  box.innerHTML=html
  const details=box.querySelector('details'), lines=box.querySelector('.receipt')
  details.ontoggle=()=>{
    if (details.open && !lines.childElementCount) lines.innerHTML=payoutLines(day,entries)
  }
  details.open=open
}

// 同一登录期间保留两个页面各自的条件，切回时以服务端的最新记录校验。
export function historyPage({admin,api,refresh,write,canWrite,dialog,closeDialog,notify}) {
  const selected=new Map(), awards=new Map(), pages=[]
  let filters={day:'today'}, data, dirty=false, autoSelect=false, checking, expanded=[], receipt=null
  // 刷新时仅恢复本标签页尚未核对完的请求，不保存登录编号或整份玩家明细。
  const [savedId,player,day]=(sessionStorage.getItem(key)||'').split(':')
  let requestId=/^[a-f0-9]{32}$/.test(savedId)?savedId:null
  let recovered=!!requestId
  if (requestId && playerNumber(player) && (day==='today' || /^\d{4}-\d\d-\d\d$/.test(day)))
    filters={player,day}
  function mount() {
    dirty=false
    $('#main').innerHTML=historyView()
    const form=$('#filters')
    for (const name of ['player','status','seq']) form.elements[name].value=filters[name]||''
    const number=form.elements.player
    number.onclick=()=>{ if (number.value.length===3) number.select() }
    if (data) dates(data)
    form.onsubmit=e=>{e.preventDefault();search()}
    form.onchange=e=>{if (e.target.tagName==='SELECT') search()}
    form.oninput=e=>{
      if (e.target.tagName!=='INPUT') return
      // 一旦开始输入新编号就撤下旧结果，不让旧接口响应重新启用派奖。
      if (receipt) clearReceipt()
      dirty=true
      if (e.target.name==='player') selected.clear()
      showBatch()
      $('#balance').hidden=true
      $('#results').innerHTML='<p>请重新查询。</p>'
      if (e.target.name==='player' && /^\d{3}$/.test(e.target.value)) search()
    }
    $('#main').onchange=toggle
    if (requestId) {
      recovered=true
      receipt=null
      waiting()
    }
  }
  function dates({today,days}) {
    const control=$('#filters').elements.day
    const choices=['<option value="today">今天 '+today.slice(5)+'</option>',
      ...days.filter(d=>d!==today || d===filters.day).map(d=>'<option>'+d+'</option>'),
      '<option value="">全部日期</option>'].join('')
    if (control.innerHTML!==choices) control.innerHTML=choices
    control.value=filters.day
  }
  function search(reset=false) {
    if (receipt) clearReceipt()
    const form=$('#filters')
    const next=reset?{day:'today'}:Object.fromEntries(new FormData(form))
    if (next.player) {
      next.player=playerNumber(next.player)
      if (!next.player) return notify('玩家编号为 1 至 3 位数字')
      if (!next.day) next.day='today'
      form.elements.player.value=next.player
      form.elements.day.value=next.day
    }
    if (next.seq && (!/^\d{1,8}$/.test(next.seq)||Number(next.seq)<1)) return notify('请输入有效局号')
    document.activeElement?.blur()
    // 只在查询新玩家或切换日期时全选，避免改变历史筛选后重新勾上排除项。
    if (reset || next.player!==filters.player || next.day!==filters.day || (dirty && !selected.size)) {
      selected.clear()
      autoSelect=!!next.player
    }
    filters=next
    pages.length=0
    dirty=false
    query()
  }
  function query(move=0) {
    if (move>0) pages.push(data.rounds.at(-1).id)
    if (move<0) pages.pop()
    filters.before=pages.at(-1)||''
    if (move) $('#results').scrollIntoView()
    else {
      $('#balance').hidden=true
      $('#balance').replaceChildren()
    }
    $('#results').innerHTML='<div class="loading">正在查询…</div>'
    expanded=[]
    data=null
    showBatch()
    refresh(true)
  }
  function path() {
    const params=new URLSearchParams(filters)
    const watch=first(selected)
    if (!filters.player && watch) {
      params.set('track',watch.player)
      params.set('trackDay',watch.day)
    }
    return 'history?'+params
  }
  function snapshot() {
    expanded=[...document.querySelectorAll('.history-round[open]')].map(el=>el.dataset.round)
  }
  function draw() {
    const anchor=[...document.querySelectorAll('.history-round')].find(n=>n.getBoundingClientRect().bottom>0)
    const top=anchor?.getBoundingClientRect().top
    if ($('.history-round')) snapshot()
    $('#auto-mode').hidden=data.mode!=='auto'
    $('#results').innerHTML=historyResults(data,filters)
    for (const el of document.querySelectorAll('.history-round')) {
      const r=data.rounds.find(r=>r.id===Number(el.dataset.round))
      el.ontoggle=()=>{
        if (el.open && !el.querySelector('.round-detail'))
          el.insertAdjacentHTML('beforeend',roundDetail(r,admin,selected,filters.player,
            filters.player || (filters.status && filters.status!=='no-win')))
      }
      if (expanded.includes(el.dataset.round)) { el.open=true; el.ontoggle() }
    }
    const box=$('#balance')
    box.hidden=!filters.player
    if (filters.player) {
      const scroll=$('.due-list')?.scrollTop||0
      box.innerHTML=balanceView(filters.player,filters.day==='today'?data.today:filters.day,data.pending,selected,data.held)
      if ($('.due-list')) $('.due-list').scrollTop=scroll
    }
    showBatch()
    if (anchor && top<100) {
      const replacement=$('[data-round="'+anchor.dataset.round+'"]')
      if (replacement) window.scrollBy(0,replacement.getBoundingClientRect().top-top)
    }
  }
  function update(next) {
    if (dirty) return
    if (filters.day==='today' && ((data && data.today!==next.today) || (selected.size && first(selected).day!==next.today))) {
      selected.clear()
      autoSelect=false
      if (checking) closeDialog()
      checking=null
      pages.length=0
      notify('已跨日，请重新核对当天奖励')
      if (filters.before) return query()
    }
    if (data && data.modeVersion!==next.modeVersion) {
      if (checking) closeDialog()
      checking=null
      notify('派发模式已变化，请核对后再操作')
    }
    const previous=data?.pending
    dates(next)
    data=next
    awards.clear()
    for (const r of data.rounds)
      for (const b of r.bets) if (b.points) awards.set(b.id,{...b,day:r.day,seq:r.seq})
    // 不只检查当前十局。新中奖不自动加入已在核对的批次，保留手动取消的选择。
    if (data.pending) {
      const valid=new Map(data.pending.map(b=>[b.id,b]))
      for (const b of data.pending) awards.set(b.id,b)
      const stale=b=>valid.get(b.id)?.version!==b.version
      const removed=[...selected.values()].filter(stale)
      for (const b of removed) selected.delete(b.id)
      if (removed.length) notify('第 '+removed[0].seq+' 局等奖励已更新，请重新核对')
      else if (filters.player && previous && !requestId && data.pending.length>previous.length)
        notify('新增待派奖励，请核对后勾选')
      if (autoSelect) selectAll()
      autoSelect=false
    }
    if (checking && awards.get(checking.id)?.version!==checking.version) {
      closeDialog()
      notify('奖励已变更，请重新核对')
    }
    draw()
  }
  function selectAll() {
    for (const b of data.pending) selected.set(b.id,b)
  }
  function showBatch() {
    const box=$('#batch'), list=[...selected.values()]
    box.hidden=dirty || !list.length || !!requestId || !data
    document.body.classList.toggle('has-batch',!box.hidden || !!requestId)
    if (box.hidden) box.replaceChildren()
    else renderBar(box,batchView(list,filters.player),list[0].day,list)
    if ($('#subtotal')) $('#subtotal').textContent=sum(list)+' 分'
    if (data?.pending && $('[data-act=all]')) $('[data-act=all]').disabled=data.pending.length===selected.size
    if ($('#balance [data-act=clear]')) $('#balance [data-act=clear]').disabled=!selected.size
  }
  function toggle(e) {
    const input=e.target
    if (!input.matches('input[type=checkbox]')) return
    const b=awards.get(Number(input.dataset.id))
    const prior=first(selected)
    if (!b || b.delivery || !data || dirty || !canWrite('payout') || (requestId && !receipt)) {
      input.checked=selected.has(b?.id)
      return
    }
    if (prior && (b.player!==prior.player || b.day!==prior.day)) {
      input.checked=false
      return notify('每次只能选择同一玩家、同一开奖日的奖励')
    }
    if (receipt) clearReceipt()
    if (input.checked) selected.set(b.id,b)
    else selected.delete(b.id)
    // 同一笔可能同时出现在待派明细和展开的历史局次中。
    for (const el of document.querySelectorAll('input[data-id="'+b.id+'"]')) {
      el.checked=input.checked
      el.closest('.bet')?.classList.toggle('selected',input.checked)
    }
    showBatch()
  }
  function waiting() {
    $('#filters').inert=true
    $('#transfer').hidden=false
    $('#transfer').innerHTML='<p>正在核对派发结果，确认前请勿转分。</p>'
    showBatch()
  }
  function showReceipt(value) {
    if (receipt && receipt.current===value.current && receipt.remaining===value.remaining) return
    const box=$('#transfer')
    const initial=!receipt
    receipt=value
    $('#filters').inert=false
    box.classList.toggle('changed',!value.current)
    renderBar(box,transferView(value,recovered),value.day,value.entries)
    // 原确认按钮的位置会变成“下一位”，防止连点把转分金额直接带走。
    if (initial && !recovered) {
      const next=box.querySelector('[data-act=next-player]')
      next.disabled=true
      setTimeout(()=>{ next.disabled=false },450)
    }
  }
  function clearReceipt() {
    sessionStorage.removeItem(key)
    receipt=requestId=null
    recovered=false
    $('#filters').inert=false
    $('#transfer').hidden=true
    $('#transfer').classList.remove('changed')
    $('#transfer').replaceChildren()
    document.body.classList.remove('has-batch')
  }
  async function recover() {
    if (!requestId) return
    const id=requestId
    const {value}=await api('payout?requestId='+id)
    if (id!==requestId || !$('#transfer') || sessionStorage.getItem(key)?.split(':')[0]!==id) return
    if (value?.paid) {
      if (!receipt) notify()
      selected.clear()
      showReceipt(value)
    } else {
      clearReceipt()
      notify(value?'已取消派发标记':'未查到本次标记，请核对最新记录，勿转分')
    }
  }
  function submit(entries,paid) {
    checking=null
    if (!canWrite('payout') || dirty || !data || (requestId && !receipt) || !entries.length) return
    if (receipt) clearReceipt()
    const {day,player}=entries[0]
    // 此标识用于丢失响应后的查询，不向外部积分工具发送任何请求。
    requestId=Array.from(crypto.getRandomValues(new Uint8Array(16)),v=>v.toString(16).padStart(2,'0')).join('')
    sessionStorage.setItem(key,[requestId,player,filters.day||day].join(':'))
    waiting()
    write('payout',{entries:entries.map(({id,version})=>({id,version})),paid,confirmed:!paid,
      day,player,today:filters.day==='today',modeVersion:data.modeVersion,requestId},value=>{
      selected.clear()
      if (paid) showReceipt(value)
      else {clearReceipt();notify('已取消派发标记')}
    })
  }
  async function action(name,id) {
    if (requestId && !receipt) return
    if (dirty && name!=='reset') return
    const bet=awards.get(id)
    switch(name) {
      case 'cancel-paid':
        if (!admin || !bet?.paid || !canWrite('payout')) return
        checking=bet
        return dialog('取消已派发标记？',cancelSummary(bet),'确认取消标记',()=>submit([bet],false),true)
      case 'batch': return submit([...selected.values()],true)
      case 'all':
        if (!data || !canWrite('payout')) return
        if (receipt) clearReceipt()
        selectAll();draw();break
      case 'clear': selected.clear();draw();break
      case 'dismiss-result': return clearReceipt()
      case 'older': query(1);break
      case 'newer': query(-1);break
      case 'reset': case 'next-player':
        $('#filters').reset()
        search(true)
        if (name==='next-player') {
          window.scrollTo(0,0)
          $('#filters').elements.player.focus()
        }
        break
      case 'audit': {
        const {value}=await api('audit/'+id)
        if (bet && $('#results') && awards.get(id)===bet) dialog('派发操作记录',logView(bet,value))
      }
    }
  }
  return {mount,path,update,snapshot,recover,action,dismiss:()=>{checking=null},hasRequest:()=>!!requestId}
}

export function statsPage(helpers) {
  const {api,refresh,notify}=helpers
  const delivery=deliveryPanel(helpers)
  let range={start:'today'}
  function mount() {
    $('#main').innerHTML=statsView()+'<section class="panel" id="delivery"></section>'
    const form=$('#range')
    const {period,start,end}=form.elements
    period.value=range.end?'custom':range.start?'today':'all'
    start.value=range.end?range.start:''
    end.value=range.end||''
    const fields=$('.range-fields')
    fields.hidden=period.value!=='custom'
    period.onchange=()=>{
      fields.hidden=period.value!=='custom'
      if (!fields.hidden) return
      range=period.value==='today'?{start:'today'}:{}
      refresh(true)
    }
    form.onsubmit=e=>{
      e.preventDefault()
      if (start.value>end.value) return notify('结束日期不能早于开始日期')
      range={start:start.value,end:end.value}
      refresh(true)
    }
  }
  function update(data) {
    $('#metrics').innerHTML=renderStats(data,range)
    delivery.update(data.rewards)
    const {start,end}=$('#range').elements
    if (!start.value) start.value=data.today
    if (!end.value) end.value=data.today
    $('#checked').textContent=''
  }
  async function action(name,id) {
    if (name!=='check') return delivery.action(name,id)
    const el=$('#checked')
    el.textContent='正在核对…'
    const {value}=await api('check')
    el.textContent=value.length?'发现 '+value.length+' 局异常，首笔 '+value[0].day+' 第 '+value[0].seq+' 局':'全部记录核对一致'
  }
  return {mount,path:()=>'stats?'+new URLSearchParams({...range,jobs:delivery.page()}),update,action}
}
