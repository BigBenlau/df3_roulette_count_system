import {button} from './ui.js'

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
    ${j.reported?`<p class="warning">应发 ${j.points} 分 · 对方上报 ${j.reported} 分，请核对账本</p>`:''}
    <p>上次 ${time(j.lastAt)}${!manual && j.dueAt?' · 下次 '+time(j.dueAt):''}</p>
    ${held || manual?`<div class="row">${button('verified','核实已到账','soft',attr)}
      ${button('release','转为手动','link danger',attr)}</div>`:''}</div>`
}

export function deliveryPanel({dialog,write,notify,refresh,canWrite}) {
  let state,page=1
  function update(data) {
    state=data
    const {mode,configured,lastPoll,online,counts,jobs,events,pages}=state
    page=state.page
    const manual=mode==='manual'
    const locked=counts.total-counts.queued
    const blocked=manual && (!configured || locked)
    const box=document.querySelector('#delivery')
    const expanded=box.querySelector('details')?.open
    const scroll=box.querySelector('.records')?.scrollTop||0
    box.innerHTML=`<div class="row"><h2>积分派发</h2><span class="tag ${manual?'':'ok'}">${manual?'全手动':'自动'}</span></div>
      <div class="row"><span>${!configured?'未配置轮询密钥':online?'轮询正常':'近期未收到轮询'}</span>
      ${button(manual?'auto':'manual',manual?'启用自动':'切换全手动','soft',blocked?'disabled':'')}</div>
      ${lastPoll?`<small>最近成功轮询 ${time(lastPoll)} · UTC+8</small>`:''}
      ${!manual && !online?'<p class="warning">自动派发可能延迟。请检查积分系统连接，勿自行补发。</p>':''}
      <p>全部日期 · 待交付 ${counts.queued} 笔 · 已交付未结 ${locked} 笔</p>
      ${locked?`<p class="warning">其中待核对 ${counts.review} 笔，重试过 ${counts.retried} 笔<br>
        最早交付 ${time(counts.oldest)}${manual?'。请核对后再启用自动。':''}</p>
        <div class="records">${jobs.map(j=>jobView(j,manual)).join('')}</div>
        ${pages>1?`<div class="row">${button('jobs-prev','上一页','soft',page===1?'disabled':'')}
          <small>${page} / ${pages}</small>${button('jobs-next','下一页','soft',page===pages?'disabled':'')}</div>`:''}`:''}
      ${events.length?`<details ${expanded?'open':''}><summary>最近操作与异常</summary>${events.map(e=>
        `<p>${time(e.time)}　${actions[e.action]} ${e.round||''} ${e.player||''} ${e.points?e.points+' 分':''}</p>`).join('')}</details>`:''}`
    if (locked) box.querySelector('.records').scrollTop=scroll
  }
  function action(name,id) {
    if (name==='jobs-next' || name==='jobs-prev') {
      page+=name==='jobs-next'?1:-1
      document.querySelector('#delivery .records').scrollTop=0
      return refresh(true)
    }
    if (!state || !Object.hasOwn(prompt,name) || !canWrite('rewards')) return
    const body={action:name,modeVersion:state.version,confirmed:true}
    let info=''
    if (name==='verified' || name==='release') {
      const job=state.jobs.find(j=>j.id===id)
      if (!job) return
      Object.assign(body,{id,version:job.version})
      info=`<p><b>${job.ref} · ${job.points} 分</b></p>`
    }
    dialog(actions[name]+'？',info+'<p>'+prompt[name]+'</p>',name==='verified'?'确认已到账':'确认'+actions[name],()=>{
      write('rewards',body,()=>{ notify('已'+actions[name]);refresh(true) })
    },name==='release' || name==='manual')
  }
  return {update,action,page:()=>page}
}
