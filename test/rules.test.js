import test from 'node:test'
import assert from 'node:assert/strict'
import {combine,playerNumber,positions,score,grid,numbers,tone} from '../public/rules.js'

test('玩家编号仅接受一至三位数字，零有效',()=>{
  for (const v of [null,7,undefined,'',' 7','7 ','+7','A7','0000','1.2','1\n','００７']) {
    assert.equal(playerNumber(v),null)
  }
  for (let i=0;i<=999;i++) {
    for (const w of [1,2,3]) assert.equal(playerNumber(String(i).padStart(w,'0')),String(i).padStart(3,'0'))
  }
})

test('实物画布 123 个位置 × 38 个结果，独立核对全部 4,674 种计分',()=>{
  const cloth=[
    [34,31,28,25,22,19,16,13,10,7,4,1],
    [35,32,29,26,23,20,17,14,11,8,5,2],
    [36,33,30,27,24,21,18,15,12,9,6,3]
  ]
  assert.deepEqual(grid,cloth.map(row=>row.map(String)))
  const results=['00','0',...cloth.flat().map(String)]
  assert.deepEqual(new Set(numbers),new Set(results))
  const cases=new Map()
  const gestures=new Map()
  function expected(list,payout,name) {
    const members=list.slice().sort((a,b)=>a-b).map(String)
    cases.set(name||members.join('-'),{members,payout})
  }
  for (const n of results) expected([n],36)
  for (let row=0;row<3;row++) for (let col=0;col<12;col++) {
    for (let y=0;y<3;y++) for (let x=0;x<12;x++) {
      const d=Math.max(Math.abs(y-row),Math.abs(x-col))
      if (d!==1) continue
      const a=cloth[row][col], b=cloth[y][x]
      const set=a!==b && x!==col && y!==row?[a,b,cloth[row][x],cloth[y][col]]:[a,b]
      expected(set,set.length===2?18:9)
      gestures.set(a+','+b,set.sort((p,q)=>p-q).join('-'))
    }
  }
  const black=[2,4,6,8,10,11,13,15,17,20,22,24,26,28,29,31,33,35]
  expected(black,2,'black')
  expected(cloth.flat().filter(n=>!black.includes(n)),2,'red')
  expected(cloth.flat().filter(n=>n<19),2,'low')
  expected(cloth.flat().filter(n=>n>=19),2,'high')
  expected(Array.from({length:18},(_,i)=>i*2+1),2,'odd')
  expected(Array.from({length:18},(_,i)=>i*2+2),2,'even')
  assert.equal(cases.size,123)
  assert.deepEqual(new Set(positions.keys()),new Set(cases.keys()))
  const types={single:38,split:57,corner:22,outside:6}
  for (const [kind,n] of Object.entries(types))
    assert.equal([...positions.values()].filter(p=>p.kind===kind).length,n)
  for (const a of results) {
    assert.equal(tone(a),Number(a)===0?'green':black.includes(Number(a))?'black':'red')
    for (const b of results) assert.equal(combine(a,b),gestures.get(a+','+b))
  }
  let checked=0
  for (const [key,{members,payout}] of cases) for (const result of results) {
    assert.equal(score(key,result),members.includes(result)?payout:0,key+' / '+result)
    checked++
  }
  assert.equal(checked,4674)
  assert.throws(()=>score('3-4','3'))
  assert.throws(()=>score('0',0))
})
