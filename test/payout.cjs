// 真实浏览器、三套独立会话和隔离内存库。覆盖同步、超时后查证及换日。
const {chromium,webkit,devices}=require('playwright')
const {once}=require('node:events')
const assert=require('node:assert/strict')
const {randomBytes}=require('node:crypto')
const {join}=require('node:path')
const code=()=>randomBytes(12).toString('hex')

async function run() {
  const {createApp}=await import('../server.js')
  let now=Date.parse('2026-12-26T23:59:40+08:00')
  const codeA=code(),codeB=code()
  const server=createApp({codeA,codeB,secure:false,filename:':memory:',clock:()=>now})
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const base='http://127.0.0.1:'+server.address().port
  const browser=process.env.WEBKIT?await webkit.launch():await chromium.launch({executablePath:process.env.CHROMIUM_PATH})
  const errors=[]
  const tap=(p,name)=>p.tap('[data-act="'+name+'"]')
  const checked=(p,count)=>p.waitForFunction(n=>document.querySelectorAll('.reward input:checked').length===n,count)
  const shot=async(p,name)=>{
    if (process.env.SCREENSHOT_DIR) await p.screenshot({path:join(process.env.SCREENSHOT_DIR,'df3-pay-'+name+'.png'),scale:'css'})
  }
  async function login(pass) {
    const p=await browser.newPage({...devices['iPhone 12'],viewport:{width:390,height:744}})
    p.setDefaultTimeout(5500)
    p.on('pageerror',e=>errors.push(e.message))
    await p.goto(base+'/#history')
    await p.fill('#code',pass)
    await p.tap('#login [type=submit]')
    await p.waitForSelector('#sync[data-transport=live]')
    return p
  }
  let cursor='0',a,b,c
  async function round() {
    for (const action of ['start','save','review','lock','draw']) {
      const response=await a.request.post(base+'/api/round',{headers:{'X-DF3':'1'},
        data:{action,cursor,player:'7',position:'17',outcome:'17'}})
      assert.equal(response.status(),200)
      cursor=(await response.json()).cursor
    }
  }
  try {
    a=await login(codeA)
    for (let i=0;i<12;i++) await round()
    b=await login(codeB)
    c=await login(codeB)
    for (const p of [a,b,c]) {
      await p.fill('[name=player]','007')
      await checked(p,12)
      assert.equal(await p.innerText('#due'),'432 分')
      assert.equal(await p.locator('.history-round').count(),10)
      assert.equal(await p.locator('#stats').count(),0)
    }
    await b.locator('.reward').first().tap()
    assert.equal(await b.innerText('#subtotal'),'396 分')
    await shot(b,'pending')
    await b.selectOption('[name=status]','paid')
    await b.waitForSelector('#results .empty')
    await checked(b,11)
    await b.selectOption('[name=status]','')
    await b.waitForSelector('.history-round')
    await b.fill('[name=player]','00')
    assert.equal(await b.locator('[data-act=batch]:visible').count(),0)
    await b.fill('[name=player]','008')
    await b.waitForFunction(()=>document.querySelector('#due')?.innerText==='0 分')
    await b.fill('[name=player]','007')
    await checked(b,12)
    await b.locator('.reward').first().tap()
    await round()
    await b.waitForFunction(()=>document.querySelector('#due')?.innerText==='468 分')
    await checked(b,11)
    await a.locator('.reward').first().tap()
    await tap(a,'stats')
    await tap(a,'check')
    await a.waitForFunction(()=>document.querySelector('#checked')?.innerText==='全部记录核对一致')
    await tap(a,'history')
    await checked(a,13)
    // 丢弃写入后的响应，客户端只读取本次记录，不能再发一次 POST。
    let sent=0
    await b.route('**/api/payout',async route=>{
      sent++
      assert.equal((await route.fetch()).status(),200)
      await route.abort()
    })
    await tap(b,'batch')
    await b.waitForSelector('#transfer .balance')
    assert.match(await b.innerText('#transfer'),/396 分/)
    assert.match(await b.innerText('#transfer'),/72 分/)
    await b.waitForSelector('[data-act=finish]:enabled')
    await shot(b,'receipt')
    await checked(c,1)
    assert.equal(await c.innerText('#due'),'72 分')
    assert.equal(await c.innerText('#subtotal'),'36 分')
    assert.equal(sent,1)
    await b.reload()
    await b.waitForSelector('#transfer .balance')
    assert.match(await b.innerText('#transfer'),/396 分/)
    await tap(b,'finish')
    await b.unroute('**/api/payout')
    await c.setViewportSize({width:320,height:590})
    await shot(c,'small')
    assert.equal(await c.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true)
    await checked(a,2)
    await tap(a,'clear')
    await a.locator('.reward').last().tap()
    await checked(a,1)
    // 两次点击都到达网络层后才放行，避免第一台的推送提前撤掉另一台的按钮。
    let arrivals=0, release
    const barrier=new Promise(resolve=>{release=resolve})
    for (const p of [a,c]) await p.route('**/api/payout',async route=>{
      if (++arrivals===2) release()
      await barrier
      await route.continue()
    },{times:1})
    await Promise.all([tap(a,'batch'),tap(c,'batch')])
    await a.waitForFunction(()=>!!document.querySelector('#transfer .balance')||document.querySelector('#due')?.innerText==='36 分')
    await c.waitForFunction(()=>!!document.querySelector('#transfer .balance')||document.querySelector('#due')?.innerText==='36 分')
    await Promise.all([a,c].map(p=>p.waitForFunction(()=>(!document.querySelector('.transferring') || !!document.querySelector('#transfer .balance')))))
    assert.equal(arrivals,2)
    const completed=await Promise.all([a,c].map(p=>p.isVisible('#transfer .balance')))
    assert.equal(completed.filter(Boolean).length,1)
    const winner=completed[0]?a:c
    await tap(winner,'finish')
    await b.context().setOffline(true)
    await tap(b,'refresh')
    await b.waitForSelector('#sync.offline')
    await round()
    await b.context().setOffline(false)
    await b.waitForFunction(()=>document.querySelector('#due')?.innerText==='72 分')
    now+=30000
    await b.waitForFunction(()=>document.querySelector('#due')?.innerText==='0 分')
    await b.selectOption('[name=day]','2026-12-26')
    await checked(b,2)
    assert.equal(await b.innerText('#due'),'72 分')
    // 代理未升级 WebSocket 时仍能自动看到新结果，手动指定旧日期的页面应保持不变。
    await c.addInitScript(()=>{window.WebSocket=undefined})
    await c.reload()
    await c.waitForSelector('#sync[data-transport=poll]')
    await round()
    await c.waitForSelector('.history-round')
    assert.equal(await b.inputValue('[name=day]'),'2026-12-26')
    assert.equal(await b.innerText('#due'),'72 分')
    await tap(c,'connection')
    assert.match(await c.innerText('#modal'),/定时同步.*上次同步/)
    assert.deepEqual(errors,[])
    console.log('通过：单日全选、排除单笔、换玩家、三端同步、超时查证、并发防重、断线及跨日')
  } catch (err) {
    for (const [i,p] of [a,b,c].entries()) if (p) await shot(p,'failure'+i)
    console.error(errors)
    throw err
  } finally {
    await browser.close()
    server.stop()
  }
}
run().catch(err=>{console.error(err);process.exitCode=1})
