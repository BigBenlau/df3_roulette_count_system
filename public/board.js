import {grid,outside,combine,positions,tone,describe} from './rules.js'

const cells = [
  ['00',0,1,1,3], ['0',13,1,1,3],
  ...grid.flatMap((row,y)=>row.map((key,i)=>[key,i+1,y+1,1,1])),
  ...outside.map(([key],i)=>[key,1+i%3*4,i<3?0:4,4,1])
]
const coord = new Map(cells.map(([key,x,y,w,h])=>[key,[x+w/2,y+h/2]]))
const label = key => ({low:'小 <small>1–18</small>',high:'大 <small>19–36</small>'})[key] || positions.get(key).label
const slots = key => coord.has(key) ? [key] : positions.get(key).hits
function locate(node,key) {
  const numbers=slots(key)
  const [ax,ay]=coord.get(numbers[0])
  const [bx,by]=coord.get(numbers.at(-1))
  node.style.setProperty('--cx',(ax+bx)/2)
  node.style.setProperty('--cy',(ay+by)/2)
}

export function mountBoard(el,{review,select,message}) {
  const buttons = new Map()
  for (const [key,x,y,w,h] of cells) {
    const outer = positions.get(key).kind==='outside'
    const cell = document.createElement(review?'div':'button')
    cell.className = 'cell ' + (outer ? 'outer '+key : tone(key))
    cell.dataset.key = key
    cell.setAttribute('aria-label',describe(key))
    for (const [prop,n] of Object.entries({x:x+1,y:y+1,w,h,r:15-x-w})) cell.style.setProperty('--'+prop,n)
    cell.innerHTML = '<span>'+label(key)+'</span>'
    buttons.set(key,cell)
    el.append(cell)
  }
  let lit=[]
  function light(key) {
    for (const cell of lit) cell.classList.remove('hit')
    lit=key ? slots(key).map(n=>buttons.get(n)) : []
    for (const cell of lit) cell.classList.add('hit')
  }
  // 两个阶段使用同一组位置坐标。登记时只更新数字，保留原来的触控格和手势处理。
  const markers=new Map()
  function setCounts(groups) {
    for (const [key,marker] of markers) if (!groups.has(key)) {
      marker.remove()
      markers.delete(key)
      buttons.get(key)?.classList.remove('occupied')
    }
    for (const [key,players] of groups) {
      let marker=markers.get(key)
      if (!marker) {
        marker=document.createElement(review?'button':'span')
        marker.className='marker '+positions.get(key).kind
        marker.dataset.position=key
        if (review) {
          marker.setAttribute('aria-pressed','false')
          marker.setAttribute('aria-controls','verify-selection')
          for (const n of slots(key)) buttons.get(n).classList.add('covered')
        } else marker.setAttribute('role','img')
        locate(marker,key)
        buttons.get(key)?.classList.add('occupied')
        markers.set(key,marker)
        el.append(marker)
      }
      if (marker.textContent===String(players.length)) continue
      marker.textContent=players.length
      marker.title=describe(key)+' · '+players.length+' 人'
      marker.setAttribute('aria-label',marker.title)
    }
  }
  if (review) {
    el.classList.add('review-board')
    setCounts(review)
    const panel=el.closest('.verify')
    const hint=panel.querySelector('.verify-hint')
    const players=panel.querySelector('.verify-players')
    const all=hint.textContent
    const switchView=panel.querySelector('#view-list')
    const listLabel=switchView.textContent
    let focus
    // 滑动停下时保留完整的三位编号，旋转手机后按实际可用宽度重排。
    function fitPlayers() {
      if (players.hidden) return
      const visible=Math.max(1,Math.floor((players.clientWidth+5)/48))
      const scroll=players.childElementCount>visible
      players.classList.toggle('scrollable',scroll)
      players.style.setProperty('--visible',visible)
      players.tabIndex=scroll?0:-1
    }
    new ResizeObserver(fitPlayers).observe(players)
    function view(list) {
      panel.classList.toggle('list-view',list)
      switchView.textContent=list?'返回画布':listLabel
      switchView.setAttribute('aria-pressed',String(list))
      const ids=list ? null : review.get(focus)
      hint.textContent=list?'点清单查看放币位置':ids?describe(focus)+' · '+ids.length+' 人':all
      players.hidden=!ids
      players.replaceChildren()
      if (ids) {
        for (const id of ids) {
          const item=document.createElement('strong')
          item.className='mono'
          item.textContent=id
          players.append(item)
        }
        fitPlayers()
        players.scrollTop=players.scrollLeft=0
      }
    }
    switchView.onclick=()=>view(!panel.classList.contains('list-view'))
    panel.addEventListener('click',event=>{
      const target=event.target.closest('[data-position]')
      if (!target) return
      const key=target.dataset.position
      const fromList=panel.classList.contains('list-view')
      focus=focus===key && !fromList ? null : key
      light(focus)
      el.classList.toggle('focused',!!focus)
      for (const node of panel.querySelectorAll('[data-position]'))
        node.setAttribute('aria-pressed',String(node.dataset.position===focus))
      view(false)
      if (focus && !fromList && !el.contains(target)) lit[0].scrollIntoView({block:'center'})
    })
    return
  }

  const hint=el.closest('.picker').querySelector('.hint')
  const pin=document.createElement('i')
  pin.className='pin'
  el.append(pin)
  let drag, preview, target, previous=[null]
  function show(key,phase='idle') {
    light(key)
    el.dataset.phase=phase
    target?.classList.remove('target')
    target=markers.get(key)
    target?.classList.add('target')
    pin.hidden=lit.length<2 || !!target
    if (!pin.hidden) locate(pin,key)
    if (phase==='invalid') hint.textContent='松开取消 · 请拖到相邻格或对角格'
    else if (phase==='press') hint.textContent=describe(key)+' · 松开填写编号'
    else if (phase==='selected') hint.textContent='已选 · '+describe(key)
    else if (phase==='saving') hint.textContent='保存中 · '+describe(key)
    else hint.textContent='点按选一格 · 拖到邻格选两号，对角选四号'
  }
  const at = (e,inset=2) => {
    const b=document.elementFromPoint(e.clientX,e.clientY)?.closest('[data-key]')
    if (!b || !el.contains(b)) return null
    const rect=b.getBoundingClientRect()
    return Math.min(e.clientX-rect.left,rect.right-e.clientX,e.clientY-rect.top,rect.bottom-e.clientY)>=inset ? b.dataset.key : null
  }
  function track(e) {
    const distance=Math.hypot(e.clientX-drag.x,e.clientY-drag.y)
    // 手指小幅抖动可以保留单格。明显拖动后回到原格、越界或擦过边线均取消。
    if (distance>=12) drag.moved=true
    const key=at(e,drag.moved && e.pointerType==='touch'?5:2)
    if (!drag.moved) return key===drag.key ? key : null
    return key && combine(drag.key,key)
  }
  function cancel() {
    drag=null
    show(...previous)
  }
  el.onpointerdown=e=>{
    if (!e.isPrimary || drag) { cancel(); return }
    if (e.button!==0) return
    const key=at(e)
    if (!key) return
    message()
    drag={id:e.pointerId,key,x:e.clientX,y:e.clientY,moved:false}
    el.setPointerCapture(e.pointerId)
    preview=key
    show(key,'press')
  }
  el.onpointermove=e=>{
    if (drag?.id!==e.pointerId) return
    const key=track(e)
    if (key===preview) return
    preview=key
    show(key,key?'press':'invalid')
  }
  el.onpointerup=e=>{
    if (drag?.id!==e.pointerId) return
    const chosen=track(e)
    if (!chosen) { cancel(); message('已取消，未保存'); return }
    if (!select(chosen)) cancel()
  }
  el.onlostpointercapture=el.onpointercancel=()=>{ if (drag) cancel() }
  el.oncontextmenu=e=>e.preventDefault()
  el.onclick=e=>{
    const key=e.target.closest('[data-key]')?.dataset.key
    if (e.detail===0 && key) select(key)
  }
  function highlight(key,phase) {
    drag=null
    previous=[key,phase]
    show(key,phase)
  }
  return {setCounts,highlight}
}
