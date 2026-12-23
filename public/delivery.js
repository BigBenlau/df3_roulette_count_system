import {button,unfinishedView} from './ui.js'

const time=ms=>new Date(ms+28800000).toISOString().slice(5,19).replace('T',' ')
const actions={manual:'切换全手动',auto:'启用自动',verified:'核实已到账',release:'转为手动',
  review:'接入方要求核对',conflict:'上报冲突',unknown_round:'局号未交付',legacy_ref:'旧流水号待核对'}
const prompt={
  manual:'立即停止新交付和重试。已交付的奖励仍可能到账，保持锁定。未交付和之后新开的奖励改由现场手动处理。',
  auto:'仅自动处理启用后确认开奖的新局。原有手动奖励继续按手动流程处理。请先核实外部账本、轮询和防重复加分功能。',
  verified:'我已核对外部账本，确认该玩家已收到本笔全部积分。只更新本站记录，不再转分。',
  release:'我已核实本笔没有到账，所有旧调用已停止且不会再生效。解锁后可手动派发，错误解锁可能导致重复加分。'
}
function jobView(j,manual) {
  const held=j.state==='review'
  const attr=`data-id="${j.id}"`
  const state=held?(actions[j.reason]||'待核对'):manual?'已暂停重试':'待确认'
  return `<div><div class="row"><b>玩家 ${j.player} · ${j.points} 分</b>
    <span class="tag amber">${state}</span></div>
    <small>${j.ref} · 已交付 ${j.attempts} 次</small>
    ${j.paid?'<p class="warning">已有手动标记，请同时核对自动和手动入账，勿再转分。</p>':''}
    ${j.reported?`<p class="warning">应发 ${j.points} 分 · 对方上报 ${j.reported} 分，请核对账本</p>`:''}
    <p>上次 ${time(j.lastAt)}${!manual && j.dueAt?' · 下次 '+time(j.dueAt):''}</p>
    ${held || manual?`<div class="row">${button('verified','核实已到账','soft',attr)}
      ${button('release',j.paid?'核实均未到账':'转为手动','link danger',attr)}</div>`:''}</div>`
}

export function deliveryPanel({dialog,write,notify,refresh,canWrite}) {
  let state,page=1
  function update(data) {
    state=data
    const {mode,configured,lastPoll,lastConfirm,online,counts,jobs,events,pages,alerts,unfinished}=state
    page=state.page
    const manual=mode==='manual'
    const locked=counts.total-counts.queued
    const blocked=manual && (!configured || locked)
    const box=document.querySelector('#delivery')
    const open=[...box.querySelectorAll('details[open]')].map(el=>el.dataset.batch||el.className)
    const scroll=box.querySelector('.jobs')?.scrollTop||0
    const manualScroll=box.querySelector('.unfinished .records')?.scrollTop||0
    box.innerHTML=`<div class="row"><h2>积分派发</h2><span class="tag ${manual?'':'ok'}">${manual?'全手动':'自动'}</span></div>
      <div class="row"><span>${!configured?'未配置轮询密钥':online?'轮询已连接':'近期未收到轮询'}</span>
      ${button(manual?'auto':'manual',manual?'启用自动':'切换全手动','soft',blocked?'disabled':'')}</div>
      ${lastPoll?`<small>最近成功轮询 ${time(lastPoll)} · UTC+8</small>`:''}
      ${alerts.length?`<div class="alert-list">${alerts.map(a=>`<p class="warning">${a}</p>`).join('')}<p>先核对外部账本，勿自行补发。</p></div>`:''}
      <small>最近确认 ${lastConfirm?time(lastConfirm):'暂无'} · 最早未结 ${counts.oldest!==null?time(counts.oldest):'无'}</small>
      <p>无人中奖通知 · 未确认 ${counts.empty} 局 · 重试过 ${counts.emptyRetried} 局</p>
      ${unfinishedView(unfinished,true)}
      <p>全部日期 · 待交付 ${counts.queued} 笔 · 已交付未结 ${locked} 笔</p>
      ${locked?`<p class="warning">其中待核对 ${counts.review} 笔，重试过 ${counts.retried} 笔<br>
        ${manual?'请核对后再启用自动。':''}</p>
        <div class="records jobs">${jobs.map(j=>jobView(j,manual)).join('')}</div>
        ${pages>1?`<div class="row">${button('jobs-prev','上一页','soft',page===1?'disabled':'')}
          <small>${page} / ${pages}</small>${button('jobs-next','下一页','soft',page===pages?'disabled':'')}</div>`:''}`:''}
      ${events.length?`<details><summary>最近操作与异常 ▾</summary>${events.map(e=>
        `<p>${time(e.time)}　${actions[e.action]} ${e.round||''} ${e.player||''} ${e.points?e.points+' 分':''}</p>`).join('')}</details>`:''}`
    for (const el of box.querySelectorAll('details')) if (open.includes(el.dataset.batch||el.className)) el.open=true
    if (unfinished.length) box.querySelector('.unfinished .records').scrollTop=manualScroll
    if (locked) box.querySelector('.jobs').scrollTop=scroll
  }
  function action(name,id) {
    if (name==='jobs-next' || name==='jobs-prev') {
      page+=name==='jobs-next'?1:-1
      document.querySelector('#delivery .jobs').scrollTop=0
      return refresh(true)
    }
    if (!state || !Object.hasOwn(prompt,name) || !canWrite('rewards')) return
    const body={action:name,modeVersion:state.version,confirmed:true}
    let info=''
    if (name==='verified' || name==='release') {
      const job=state.jobs.find(j=>j.id===id)
      if (!job) return
      Object.assign(body,{id,version:job.version})
      if (job.paid && name==='release') body.uncredited=true
      info=`<p><b>${job.ref} · ${job.points} 分</b></p>`
    }
    const title=body.uncredited?'撤销标记并退回待派':actions[name]
    const detail=body.uncredited?'已确认自动、手动都未到账，旧调用不会再生效。原收据将失效。':prompt[name]
    dialog(title+'？',info+'<p>'+detail+'</p>',name==='verified'?'确认已到账':'确认'+title,()=>{
      write('rewards',body,()=>{ notify('已'+title);refresh(true) })
    },name==='release' || name==='manual')
  }
  return {update,action,page:()=>page,batch:id=>state?.unfinished.find(t=>t.id===id)}
}
