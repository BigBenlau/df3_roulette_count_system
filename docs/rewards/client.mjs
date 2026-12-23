// Node.js 24+，复制到接入方的后台程序。只由调用方的 credit 执行实际加分。
import {setTimeout as sleep} from 'node:timers/promises'

const retrySeconds = [2, 5, 10, 30, 60]

// 整批校验后才允许加分。v1 合法字段名和值都不含冒号，可按冒号总数发现多余或重复的键。
function decode(text) {
  const data = JSON.parse(text)
  const {round, rewards} = data
  const fields = text.split(':').length - 1
  if (round === null && fields === 1) return data
  const parts = typeof round === 'string' && /^(\d{4})(\d\d)(\d\d)-([1-9]\d*)$/.exec(round)
  if (!parts || !Number.isSafeInteger(+parts[4])) throw Error('局号无效')
  const day = parts.slice(1, 4).join('-')
  if (!new Date(day).toISOString().startsWith(day) || !Array.isArray(rewards) ||
      rewards.length > 50 || fields !== 2 + 3 * rewards.length) throw Error('批次无效')
  const seen = new Set()
  for (const {player, points, ref} of rewards) {
    if (typeof player !== 'string' || !/^\d{3}$/.test(player) || seen.has(player) ||
        ![2, 9, 18, 36].includes(points) || ref !== 'roulette-' + round + '-' + player)
      throw Error('奖励无效')
    seen.add(player)
  }
  return data
}

function retryAfter(value) {
  if (!value) return 0
  if (/^\d+$/.test(value)) return Number(value) * 1000
  return Math.max(0, Date.parse(value) - Date.now()) || 0
}

// 同一份上报可以重复发送。不要缓存或丢弃上报成功时返回的新任务。
export async function runRewards({origin, key, credit, signal, notice = console.warn},
                                 {send = fetch, wait = sleep} = {}) {
  const url = new URL(origin)
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' ||
      url.search || url.hash || typeof key !== 'string' || !/^[\w-]{32,128}$/.test(key) ||
      typeof credit !== 'function') throw Error('请检查 HTTPS 地址、密钥和入账函数')
  url.pathname = '/api/v1/rewards/poll'
  const headers = {'Content-Type': 'application/json', 'X-Roulette-Key': key}
  let pending = {}, failures = 0, delay = 0
  while (!signal?.aborted) {
    if (delay) {
      try { await wait(delay, undefined, {signal}) }
      catch (err) { if (signal?.aborted) return; throw err }
      if (signal?.aborted) return
    }
    let response, batch, text
    try {
      const timeout = AbortSignal.timeout(10000)
      response = await send(url, {
        method: 'POST', headers, redirect: 'manual', body: JSON.stringify(pending),
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout
      })
      text = await response.text()
      if (response.status === 200) batch = decode(text)
      if ([408, 429].includes(response.status) || response.status >= 500) throw Error()
    } catch {
      if (signal?.aborted) return
      const backoff = retrySeconds[Math.min(failures++, retrySeconds.length - 1)] * 1000
      delay = Math.max(backoff, retryAfter(response?.headers.get('retry-after')))
      notice('轮询未完成，将重试原请求', response?.status ?? '网络异常', delay + ' ms')
      continue
    }
    failures = delay = 0
    if (response.status === 409) {
      // 冲突时整份都未获确认。只重报其余已入账项，不重新加分。
      let error
      try { error = JSON.parse(text) } catch {}
      const players = error?.players
      const matched = error?.error === 'report_conflict' && Array.isArray(players) && players.length &&
        players.every(p => typeof p === 'string' && Object.hasOwn(pending.ack ?? {}, p))
      notice('上报冲突，请核对账本', pending.round, matched ? players : '整份上报')
      if (matched) {
        for (const p of players) delete pending.ack[p]
        if (Object.keys(pending.ack).length) continue
      }
      pending = {}
      delay = 2000
      continue
    }
    if (response.status !== 200) throw Error('请核对地址、密钥及上报内容，HTTP ' + response.status)
    pending = {}
    if (batch.round === null) { delay = 2000; continue }
    const ack = {}
    for (const {ref, player, points} of batch.rewards) {
      if (signal?.aborted) return
      // 超时也可能已入账。交给原 ref 防重，暂不上报，继续处理其他玩家。
      try {
        if (await credit({ref, player, points}) === true) { ack[player] = points; continue }
      } catch {}
      notice('尚未确认入账，等待重送', ref)
    }
    if (!batch.rewards.length || Object.keys(ack).length) pending = {round: batch.round, ack}
    else delay = 2000
  }
}
