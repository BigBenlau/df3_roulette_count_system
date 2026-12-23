// 与实物画布方向一致。手机竖屏将画布逆时针旋转 90 度。
export const grid = [0,1,2].map(row => Array.from({length: 12}, (_, i) => String(34 + row - i * 3)))
export const numbers = ['0','00', ...Array.from({length: 36}, (_, i) => String(i+1))]
const red = new Set([1,3,5,7,9,12,14,16,18,19,21,23,25,27,30,32,34,36])
export const tone = n => Number(n) === 0 ? 'green' : red.has(Number(n)) ? 'red' : 'black'
export const outside = [
  ['black','黑', n => !red.has(n)], ['even','双', n => n%2 === 0], ['high','大', n => n>18],
  ['red','红', n => red.has(n)], ['odd','单', n => n%2 === 1], ['low','小', n => n<=18]
]
export const playerNumber = value => typeof value === 'string' && /^[0-9]{1,3}$/.test(value) ? value.padStart(3,'0') : null

export const positions = new Map()
export const rewards = {single:36, split:18, corner:9, outside:2}
const paths = new Map()
export function combine(a,b) {
  return paths.get(a + '/' + b)
}
function add(kind, hits, key=hits.join('-'), label=hits.join(' / ')) {
  positions.set(key, { kind, hits, label })
  if (kind === 'split' || kind === 'corner') {
    // 将两条对角线的正反拖动映射到同一交点。
    for (let i=0; i<hits.length; i++) paths.set(hits[i] + '/' + hits[hits.length-1-i], key)
  }
}
for (const n of numbers) add('single',[n])
for (let i=1; i<=36; i++) {
  if (i%3) add('split', [i,i+1].map(String))
  if (i<=33) add('split', [i,i+3].map(String))
  if (i%3 && i<=33) add('corner', [i,i+1,i+3,i+4].map(String))
}
for (const [key,label,match] of outside) {
  add('outside', numbers.slice(2).filter(n => match(Number(n))),key,label)
}
export function score(key,outcome) {
  const p = positions.get(key)
  if (!p || !numbers.includes(outcome)) throw new RangeError('无效的下注位置或落号')
  return p.hits.includes(outcome) ? rewards[p.kind] : 0
}
export const kindNames = {single:'单号',split:'相邻两号',corner:'四号',outside:'外区'}
export function describe(key) {
  const p = positions.get(key)
  return kindNames[p.kind] + ' ' + p.label
}
export function resultText(n) {
  if (tone(n) === 'green') return '绿色 · 仅单号'
  return [tone(n)==='red'?'红':'黑', Number(n)%2?'单':'双', Number(n)<=18?'小':'大'].join(' · ')
}
