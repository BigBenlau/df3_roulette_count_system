import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { BlockList } from 'node:net'
import { networkInterfaces } from 'node:os'
import { parseEnv } from 'node:util'
import { createApp } from '../server.js'

process.umask(0o077)
const filename='.env.preview'
if (!existsSync(filename)) {
  const makeCode=()=>randomBytes(6).toString('hex')
  writeFileSync(filename,[
    '# 仅供本机试用，请勿上传。以下两组编号分别对应主控和查询与派奖权限。',
    'STAFF_A_CODE='+makeCode(),
    'STAFF_B_CODE='+makeCode(),
    'PORT=37128',''
  ].join('\n'),{flag:'wx',mode:0o600})
}
const local=parseEnv(readFileSync(filename,'utf8'))
const port=Number(local.PORT)
const server=createApp({codeA:local.STAFF_A_CODE,codeB:local.STAFF_B_CODE,
  secure:false,filename:'./data/preview.sqlite'})
let lan
server.listen(port,'127.0.0.1',()=>{
  console.log('DF3 本机试用 http://127.0.0.1:'+port+'/')
  console.log('在 .env.preview 查看试用编号。数据保存在 data/preview.sqlite。')
  if (process.argv[2]!=='--lan') return
  const device=process.argv[3] || 'en0'
  const wifi=networkInterfaces()[device]?.find(n=>n.family==='IPv4' && n.cidr && !n.internal &&
    /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(n.address))
  if (!wifi) return console.error(device+' 没有可用的内网 IPv4 地址，仅开放本机试用。')
  // 两个入口共享同一个应用、会话和试用数据库，仅允许所选网卡的同网段设备。
  const subnet=new BlockList()
  subnet.addSubnet(wifi.address,Number(wifi.cidr.split('/')[1]))
  const host=wifi.address+':'+port
  const allowed=req=>req.headers.host===host && subnet.check(req.socket.remoteAddress)
  lan=createServer((req,res)=>{
    if (!allowed(req)) {
      res.writeHead(403)
      return res.end()
    }
    server.emit('request',req,res)
  })
  lan.on('upgrade',(req,socket,head)=>{
    if (!allowed(req)) return socket.destroy()
    server.emit('upgrade',req,socket,head)
  })
  lan.on('error',err=>console.error('局域网入口未启动：'+err.message))
  lan.listen(port,wifi.address,()=>console.log('同一 Wi-Fi 手机试用 http://'+host+'/'))
})
for (const signal of ['SIGINT','SIGTERM']) process.once(signal,()=>{
  if (lan?.listening) lan.close()
  server.stop()
})
