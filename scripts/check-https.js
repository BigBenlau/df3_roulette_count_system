// 从另一台设备检查实际对外的 HTTPS 入口，无需登录编号。
import {get} from 'node:https'
import {isIPv4} from 'node:net'

const [, , host, port='21425']=process.argv
if (!isIPv4(host) || !/^\d{1,5}$/.test(port) || +port<1 || +port>65535) {
  console.error('用法：node scripts/check-https.js 公网IPv4 [端口]')
  process.exit(1)
}
const deadline=Date.parse('2026-12-28T00:00:00+08:00')
function fail(message) {
  console.error('检查失败：'+message)
  process.exitCode=1
}
get({host,port,signal:AbortSignal.timeout(12000)},res=>{
  // 保留 Node 默认的证书链、有效期和 IP 地址校验。
  const cert=res.socket.getPeerCertificate()
  const expires=Date.parse(cert.valid_to)
  const localTime=new Date(expires).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false})
  console.log('签发方 %s · 到期 %s (UTC+8)',cert.issuer.O,localTime)
  if (cert.issuer.O!=="Let's Encrypt") fail('入口未使用 Let’s Encrypt 证书')
  if (!(expires>=deadline)) fail('证书未覆盖 12 月 27 日全天，请续期并重载 Nginx')
  let html=''
  res.setEncoding('utf8')
  res.on('data',part=>{if (html.length<4096) html+=part})
  res.on('error',err=>fail(err.message))
  res.on('end',()=>{
    if (res.statusCode!==200 || !html.includes('<title>DF3 · 转盘计分台</title>')) fail('未收到计分台首页')
    if (!process.exitCode) console.log('检查通过，入口 https://'+host+':'+port+'/')
  })
}).on('error',err=>fail(err.message))
