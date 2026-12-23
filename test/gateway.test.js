// 用临时目录和命令替身验证共用网关的操作，不接触正式配置或 Docker 服务。
import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,copyFileSync,statSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {spawnSync} from 'node:child_process'

test('共用网关初始化不回显编号、不覆盖已有配置，拒绝错误网络，停用保留卷',t=>{
  const cwd=mkdtempSync(join(tmpdir(),'df3-gateway-'))
  t.after(()=>rmSync(cwd,{recursive:true,force:true}))
  mkdirSync(join(cwd,'scripts'))
  copyFileSync(new URL('../scripts/df3.sh',import.meta.url),join(cwd,'scripts/df3.sh'))
  writeFileSync(join(cwd,'docker'),`#!/bin/sh
echo "$*" >> calls
if [ "$1" = ps ]; then echo "$OWNER"; fi
if [ "$1" = network ]; then echo "$NETWORK"; fi
`,{mode:0o700})
  function run(command,ok=true,network='true example-gateway df3_net',owner='example-gateway') {
    const result=spawnSync('sh',['scripts/df3.sh',command],{cwd,encoding:'utf8',
      env:{PATH:cwd+':'+process.env.PATH,NETWORK:network,OWNER:owner}})
    assert.equal(result.status===0,ok,result.stderr)
    return result.stdout+result.stderr
  }
  const path=join(cwd,'.env'),output=run('init'),env=readFileSync(path,'utf8')
  assert.match(env,/^ROULETTE_REWARDS_KEY=$/m)
  const codes=env.match(/[a-f0-9]{24}/g)
  assert.equal(new Set(codes).size,2)
  assert.equal(statSync(path).mode & 0o777,0o600)
  for (const code of codes) assert.ok(!output.includes(code))
  run('init',false)
  assert.equal(readFileSync(path,'utf8'),env)
  run('start',false,'false example-gateway df3_net')
  run('start',false,'true unrelated df3_net')
  run('start',false,undefined,'')
  run('start',false,undefined,'example-gateway\nexample-gateway')
  assert.doesNotMatch(readFileSync(join(cwd,'calls'),'utf8'),/ up /)
  for (const action of ['check','build','start','status','stop','detach']) run(action)
  const calls=readFileSync(join(cwd,'calls'),'utf8').trim().split('\n').filter(l=>l.startsWith('compose'))
  assert.equal(calls.length,6)
  for (const call of calls) assert.ok(call.startsWith('compose -p df3 --env-file .env -f compose.yaml -f compose.gateway.yaml '))
  assert.ok(calls.at(-1).endsWith(' down'))
})
