// 使用 Playwright 的 iPhone 12 设置及 WebKit 引擎，所有写入只在内存中进行。
const {webkit,devices}=require('playwright')
const assert=require('node:assert/strict')
const {once}=require('node:events')
const {join}=require('node:path')
const {randomBytes}=require('node:crypto')

async function run(){
  const {createApp}=await import('../server.js')
  const codeA=randomBytes(10).toString('hex')
  let now=Date.parse('2026-12-26T23:59:58+08:00')
  const server=createApp({codeA,codeB:randomBytes(10).toString('hex'),filename:':memory:',secure:false,clock:()=>now})
  const browser=await webkit.launch()
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const phone=devices['iPhone 12']
  const p=await browser.newPage(phone)
  p.setDefaultTimeout(6500)
  const errors=[]
  p.on('pageerror',err=>errors.push(err.message))
  async function shot(name){
    if (process.env.SCREENSHOT_DIR) await p.screenshot({path:join(process.env.SCREENSHOT_DIR,'df3-ios-'+name+'.png'),scale:'css'})
  }
  const tap=act=>p.tap('[data-act="'+act+'"]')
  async function screen(width,height,insets=[0,0,0,0]){
    await p.setViewportSize({width,height})
    await p.evaluate(values=>{
      for (const [i,side] of ['top','right','bottom','left'].entries())
        document.documentElement.style.setProperty('--safe-'+side,values[i]+'px')
    },insets)
    await p.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done()))))
  }
  async function fit(phase){
    const measures=await p.evaluate(()=>{
      const area=document.querySelector('dialog[open]') || document.querySelector('.workspace')
      const bottom=parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--safe-bottom'))
      return [innerWidth,innerHeight,document.documentElement.scrollWidth,document.documentElement.scrollHeight,
        Math.round(area.querySelector('.actions, .dialog-actions').getBoundingClientRect().bottom)+bottom,area.scrollHeight-area.clientHeight,
        area.scrollWidth-area.clientWidth]
    })
    const [w,h,sw,sh,y,overflow,wide]=measures
    assert.ok(sw<=w+1 && sh<=h+1 && y<=h+1 && overflow<=1 && wide<=1,phase+' '+measures)
  }
  try {
    await p.goto('http://127.0.0.1:'+server.address().port)
    await p.fill('#code',codeA)
    await p.tap('#login [type=submit]')
    await tap('start')
    await p.waitForSelector('.registration .board')
    const land=devices['iPhone 12 landscape'].viewport
    const cases=[
      [phone.viewport.width,phone.viewport.height], [390,724,[0,0,34,0]],
      [phone.screen.width,phone.screen.height,[47,0,34,0]], [land.width,land.height],
      [844,390,[0,47,21,47]]
    ]
    for(const size of cases) {
      await screen(...size)
      await shot('board-'+size[1])
      await fit('登记')
      for (const key of ['17','00','black']) {
        await p.tap('[data-key="'+key+'"]')
        await p.waitForSelector('#player')
        assert.equal(await p.inputValue('#player'),'')
        assert.equal(await p.locator('#player').evaluate(el=>el.readOnly),true)
        await p.tap('[data-digit="7"]')
        assert.equal(await p.inputValue('#player'),'7')
        await fit('编号弹窗')
        if(key==='17') await shot('form-'+size[1])
        await p.tap('#player-form [data-act=dismiss]')
        assert.equal(await p.locator('.hit').count(),0)
      }
    }
    await screen(390,664)
    await p.tap('[data-key="17"]')
    await p.tap('[data-digit="7"]')
    await p.tap('#player-form [type=submit]')
    await p.waitForSelector('.board[data-phase=saved]')
    assert.equal(await p.innerText('.recent .mono'),'007')
    for (const size of cases) {
      await screen(...size)
      const label=p.locator('.picker .marker[data-position="17"]')
      assert.equal(await label.innerText(),'1')
      const rect=await label.boundingBox()
      await p.touchscreen.tap(rect.x+rect.width/2,rect.y+rect.height/2)
      assert.equal(await p.innerText('.chosen .ball'),'17')
      await p.tap('#player-form [data-act=dismiss]')
      await fit('人数标记')
    }
    await screen(390,664)
    // 同一位置多人、不同位置互不混入。仅在内存测试库内准备数据。
    const url=new URL('/api/',p.url()).href
    const request=p.context().request
    let state=await (await request.get(url+'current')).json()
    const players=['000',...Array.from({length:18},(_,i)=>String(100+i)),'999']
    for (const player of players) {
      const r=await request.post(url+'round',{headers:{'X-DF3':'1'},
        data:{action:'save',cursor:state.cursor,player,position:'00'}})
      assert.equal(r.status(),200)
      state=await r.json()
    }
    await p.reload()
    await p.waitForSelector('.picker .marker[data-position="00"]')
    await tap('review')
    await p.waitForSelector('.review-board')
    for (const size of [...cases,[390,664],[320,568],[568,320]]) {
      await screen(...size)
      const before=await p.locator('.review-board').boundingBox()
      await p.tap('.review-board [data-position="00"]')
      assert.deepEqual(await p.locator('.verify-players .mono').allTextContents(),players)
      assert.ok(await p.locator('.verify-players').evaluate(el=>{
        const box=el.getBoundingClientRect()
        return el.scrollLeft===0 && el.scrollWidth>el.clientWidth && [...el.children].every(item=>{
          const r=item.getBoundingClientRect()
          return r.left>=box.right-1 || r.right<=box.right+1
        })
      }))
      await fit('多人核对')
      await shot('many-'+size[1])
      await p.locator('.verify-players .mono').last().scrollIntoViewIfNeeded()
      assert.ok(await p.locator('.verify-players').evaluate(el=>el.scrollLeft+el.clientWidth>=el.scrollWidth-1))
      await p.tap('.review-board [data-position="17"]')
      assert.equal(await p.innerText('.verify-players'),'007')
      assert.deepEqual(await p.locator('.review-board').boundingBox(),before)
      await shot('review-'+size[1])
      await fit('核对')
      await p.tap('#view-list')
      await p.tap('.groups [data-position="17"]')
      assert.equal(await p.locator('.review-board .hit').count(),1)
    }
    await screen(390,664)
    await tap('lock')
    await p.tap('[data-outcome="17"]')
    for(const size of cases) {
      await screen(...size)
      await shot('locked-'+size[1])
      await fit('开奖')
    }
    await screen(390,664)
    await tap('draw')
    await tap('accept')
    await p.waitForSelector('.winner')
    await tap('history')
    await p.tap('.history-round summary')
    await p.waitForSelector('.bet')
    await shot('history')
    assert.match(await p.innerText('.bet'),/未派发/)
    await tap('current')
    await tap('start')
    await p.tap('[data-key="red"]')
    await p.tap('[data-digit="8"]')
    await p.tap('#player-form [type=submit]')
    await p.waitForSelector('.board[data-phase=saved]')
    await p.reload()
    await p.waitForSelector('.recent .mono')
    assert.equal(await p.innerText('.counts'),'1 人')
    assert.equal(await p.innerText('.recent .mono'),'008')
    assert.equal(await p.locator('.hit').count(),0)
    assert.equal(await p.innerText('.picker .marker[data-position="red"]'),'1')
    await shot('saved-count')
    await tap('review')
    await p.waitForSelector('.review-board')
    await p.reload()
    await p.waitForSelector('.review-board .marker')
    await p.tap('.review-board .marker')
    assert.equal(await p.innerText('.verify-players'),'008')
    await tap('lock')
    await p.waitForSelector('[data-outcome="00"]')
    await p.reload()
    await p.tap('[data-outcome="00"]')
    assert.equal(await p.innerText('.round-head h1'),'第 2 局')
    now+=4000
    await p.waitForFunction(()=>document.querySelector('.round-head .date')?.textContent==='2026.12.27')
    assert.equal(await p.innerText('.round-head h1'),'第 1 局')
    assert.equal(await p.innerText('#preview .ball'),'00')
    await tap('draw')
    await tap('accept')
    await p.waitForSelector('.completed .empty')
    await tap('history')
    await p.tap('.history-round summary')
    await p.waitForSelector('.miss')
    assert.equal(await p.locator('.history-round').count(),1)
    assert.equal(await p.innerText('.miss .mono'),'008')
    assert.match(await p.innerText('.round-detail'),/00:00:02 开奖/)
    assert.match(await p.innerText('.round-detail'),/无人中奖/)
    assert.doesNotMatch(await p.innerText('body'),/开局|\b[AB]\b/)
    await shot('no-win')
    await p.selectOption('[name=day]','')
    await p.waitForFunction(()=>document.querySelectorAll('.history-round').length===2)
    await tap('stats')
    await p.waitForSelector('.metrics')
    assert.equal(await p.innerText('.metrics b:first-of-type >> nth=0'),'1')
    await p.selectOption('[name=period]','custom')
    await p.fill('[name=start]','2026-12-26')
    await p.fill('[name=end]','2026-12-27')
    await p.tap('#range .primary')
    await p.waitForFunction(()=>document.querySelector('.metrics b').innerText==='2')
    await shot('stats')
    assert.deepEqual(errors,[])
    console.log('WebKit · iPhone 12：竖屏、横屏、安全区、触控、刷新保留下注、跨日开奖、无人中奖和派发状态通过')
  } catch (err) {
    await shot('failure')
    console.error(errors)
    throw err
  } finally {
    await browser.close()
    server.close()
  }
}
run().catch(err=>{console.error(err);process.exitCode=1})
