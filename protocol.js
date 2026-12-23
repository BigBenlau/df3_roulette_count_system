export class Problem extends Error {
  constructor(message, status=400) {
    super(message)
    this.status=status
  }
}

export const validDay = day => typeof day==='string' && /^\d{4}-\d\d-\d\d$/.test(day)
  && Number.isFinite(Date.parse(day)) && new Date(day).toISOString().startsWith(day)

const object = value => value!==null && typeof value==='object' && !Array.isArray(value)
const player = value => typeof value==='string' && /^\d{3}$/.test(value)

// JSON.parse 会覆盖重复键。比较引号外的冒号与解析后的成员数，也能识别转义后相同的键。
function uniqueKeys(text,data) {
  let count=0
  for (const [token] of text.matchAll(/"(?:[^"\\]|\\.)*"|:/g)) if (token===':') count++
  const stack=[data]
  while (stack.length) {
    const item=stack.pop()
    if (!item || typeof item!=='object') continue
    if (!Array.isArray(item)) count-=Object.keys(item).length
    for (const value of Object.values(item)) stack.push(value)
  }
  return count===0
}

export function parsePoll(bytes) {
  let data
  try {
    const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes)
    data=JSON.parse(text)
    if (!uniqueKeys(text,data)) throw new Error()
  } catch { throw new Problem('invalid_json') }
  const invalid=new Problem('invalid_report',422)
  if (!object(data)) throw invalid
  const keys=Object.keys(data)
  if (!keys.length) return {}
  const {round,ack,review=[]}=data
  if (!keys.every(k=>['round','ack','review'].includes(k)) || !object(ack)
    || typeof round!=='string' || !/^\d{8}-[1-9]\d*$/.test(round) || !Number.isSafeInteger(Number(round.slice(9)))
    || !Array.isArray(review) || ('review' in data && !review.length)) throw invalid
  const day=round.slice(0,4)+'-'+round.slice(4,6)+'-'+round.slice(6,8)
  const players=[...Object.keys(ack),...review]
  if (!validDay(day) || players.length>50 || !players.every(player) || new Set(players).size!==players.length
    || !Object.values(ack).every(n=>[2,9,18,36].includes(n))) throw invalid
  return {round,day,seq:round.slice(9),ack,players}
}
