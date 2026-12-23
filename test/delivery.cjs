// 本机内存库与两个手机会话。模拟积分应用轮询，绝不访问真实账本。
const {chromium,webkit,devices}=require('playwright')
const {once}=require('node:events')
const {randomBytes}=require('node:crypto')
const {join}=require('node:path')
const assert=require('node:assert/strict')
const secret=()=>randomBytes(24).toString('hex')

async function run() {
  const {createApp}=await import('../server.js')
  const codeA=secret(),codeB=secret(),rewardsKey=secret()
  const server=createApp({codeA,codeB,rewardsKey,secure:false,filename:':memory:'})
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const base='http://127.0.0.1:'+server.address().port
  const errors=[]
  const browser=process.env.WEBKIT?await webkit.launch():await chromium.launch({executablePath:process.env.CHROMIUM_PATH})
  const tap=(p,action)=>p.tap('[data-act="'+action+'"]')
  async function phone(code) {
    const p=await browser.newPage({...devices['iPhone 12'],viewport:{width:390,height:744}})
    p.setDefaultTimeout(6500)
    p.on('pageerror',e=>errors.push(e.message))
    await p.goto(base+'/#history')
    await p.fill('#code',code)
    await p.tap('#login [type=submit]')
    await p.waitForSelector('#sync[data-transport=live]')
    return p
  }
  async function check(p,name) {
    assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    if (process.env.SCREENSHOT_DIR) await p.screenshot({path:join(process.env.SCREENSHOT_DIR,'delivery-'+name+'.png'),scale:'css'})
  }
  let cursor='0'
  async function draw(p) {
    for (const action of ['start','save','review','lock','draw']) {
      const result=await p.request.post(base+'/api/round',{headers:{'X-DF3':'1'},
        data:{cursor,action,player:'007',position:'17',outcome:'17'}})
      assert.equal(result.status(),200)
      cursor=(await result.json()).cursor
    }
  }
  async function poll(body={}) {
    const r=await fetch(base+'/api/v1/rewards/poll',{method:'POST',body:JSON.stringify(body),
      headers:{'X-Roulette-Key':rewardsKey,'Content-Type':'application/json'}})
    assert.equal(r.status,200)
    return r.json()
  }
  try {
    const a=await phone(codeA),b=await phone(codeB)
    await draw(a)
    await tap(a,'stats')
    await poll()
    await tap(a,'auto')
    await tap(a,'accept')
    await a.waitForSelector('[data-act=manual]')
    await b.waitForSelector('#auto-mode:visible')
    await draw(a)
    await b.fill('[name=player]','007')
    await b.waitForSelector('#balance .held')
    assert.equal(await b.innerText('#due'),'72 分')
    assert.equal(await b.innerText('#subtotal'),'36 分')
    assert.equal(await b.locator('#balance input:checked').count(),1)
    await b.tap('[data-round="2"] summary')
    await b.waitForSelector('[data-round="2"] .bet')
    assert.equal(await b.locator('[data-round="2"] input,[data-round="2"] [data-act=paid]').count(),0)
    await check(b,'balance')
    const {round}=await poll()
    await poll({round,ack:{},review:['007']})
    await a.waitForSelector('[data-act=verified]')
    await a.locator('[data-act=verified]').scrollIntoViewIfNeeded()
    await check(a,'review')
    await tap(a,'manual')
    await tap(a,'accept')
    await a.waitForSelector('[data-act=auto]:disabled')
    await tap(a,'verified')
    await tap(a,'accept')
    await a.waitForSelector('[data-act=auto]:enabled')
    await b.waitForFunction(()=>document.querySelector('#due')?.innerText==='36 分')
    await b.waitForSelector('[data-round="2"] [data-act=audit]')
    await tap(b,'audit')
    await b.waitForSelector('dialog[open] .records')
    assert.match(await b.innerText('dialog'),/核实已到账/)
    await tap(b,'dismiss')
    await tap(a,'auto')
    await tap(a,'accept')
    await a.waitForSelector('[data-act=manual]')
    await draw(a)
    const third=await poll()
    await poll({round:third.round,ack:{'007':36}})
    await b.waitForSelector('[data-round="3"]')
    await b.tap('[data-round="3"] summary')
    await b.waitForSelector('[data-round="3"] [data-act=audit]')
    assert.match(await b.innerText('[data-round="3"]'),/已到账/)
    await check(b,'done')
    assert.deepEqual(errors,[])
    console.log('通过手机端自动开关、混合待派、冲突核实、自动到账与实时同步')
  } finally { await browser.close();server.stop() }
}
run().catch(e=>{console.error(e);process.exit(1)})
