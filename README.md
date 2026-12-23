# roulette 系统

roulette 系统用于登记下注、确认开奖、计算奖励和核对派发记录。手机和电脑共用同一个 Node.js 24 服务和 SQLite 数据卷。优先适配 iPhone 12。两组工作人员编号在服务器上配置，2～3 台设备可以同时使用。

| 权限 | 可用操作 |
|---|---|
| 主控 | 本局操作、历史与派奖、取消人工标记、数据统计、派奖模式及异常核对 |
| 查询与派奖 | 查看历史和玩家奖励，逐笔或批量确认派发。没有本局操作和统计入口 |

**手动派奖时，先在本站确认，再用外部工具转分。** 只有显示「本次应转」且标记仍有效的设备可以操作。自动派发的奖励由接入方确认入账并上报，现场不要重复转分。

## 自动派奖接入 · v1.0.0

[接入指南](docs/rewards/README.md)包含鉴权方法、完整请求与响应示例、逐笔防重、断线恢复及 15 项联调验收场景。[OpenAPI 3.1 规格](docs/rewards/openapi.yaml)可用于生成模拟请求与响应。

接入方通过 `POST /api/v1/rewards/poll` 领取奖励并上报结果。接口与工作人员网页共用 HTTPS 21425，双方均无需新开入站端口。`/api/payout` 仍仅用于人工标记。

每次请求都带 `X-Roulette-Key`。每笔奖励以完整的 `ref` 防重，例如 `roulette-20261226-501-007`。请保留小写前缀和玩家编号的前导零。

1. 首次启动和旧库升级后默认为全手动。按[部署手册](DEPLOY-SHARED-NGINX.md#自动派奖接入与更新)设置独立的 `DF3_REWARDS_KEY`。留空时轮询关闭。设置密钥后仍需由主控在「数据统计 → 积分派发」确认启用。
2. 在隔离的演练卷和测试账本核对轮询、入账及重试。只有启用后确认开奖的新局进入自动队列，未派的人工历史不会补送。每次领取同一局最多 10 笔，按 30、60、120、300 秒延迟重试，之后每 300 秒重试，流水号始终不变。重试依赖接入方继续轮询。
3. 查询页「全部待派」包括自动处理中的积分。只有可手动派发的明细能勾选，实际转分看「本次应转」。已确认的自动入账只读。统计按接入方的成功上报或主控核实结果更新，站内对账不能替代逐笔核对外部账本。
4. 故障时主控可切换全手动。未交付的奖励和新局改为手动。已交付的奖励继续锁定，接受迟到确认。主控按完整局号和玩家查对账本，到账选「核实已到账」，仅在确认未到账且旧调用不会再生效后选「转为手动」。未查明的保留锁定，核清后再启用自动。

## 本机试用

首次运行先在本目录执行 `npm ci`，安装锁定版本的 WebSocket 库 `ws`。然后运行 `npm run demo`，打开 [本机试用页](http://127.0.0.1:37128/)。第一次启动时自动生成 `.env.preview`，其中 `STAFF_A_CODE` 和 `STAFF_B_CODE` 分别对应主控和查询与派奖权限。可用普通窗口和隐私窗口同时测试。按 Ctrl+C 停止。

默认只允许本机访问。试用数据保存在 `data/preview.sqlite`，与正式服务分开。更新源码后请重启服务并刷新页面。

### 同一 Wi-Fi 下用手机试用

1. 在本目录运行 `npm run demo:lan`。若已运行本机版，先按 Ctrl+C 停止。电脑仍可访问 `http://127.0.0.1:37128/`。
2. 手机连接同一 Wi-Fi，用浏览器打开终端显示的 `http://内网IPv4:37128/`，使用同一份 `.env.preview` 中的试用编号。手机和电脑共用同一局。登录或刷新后，画布不会预选上一笔。
3. 默认使用这台 Mac 的 Wi-Fi 网卡 `en0`，也可用 `npm run demo:lan -- en1` 指定实际网卡。地址变化后需重启，并使用新网址。如无法访问，检查手机是否处于访客网络、路由器是否隔离设备，以及 macOS 是否允许 Node 接收入站连接。

优先按 iPhone 12 的 Safari 可用区域设计。手机竖屏显示纵向画布，横屏改为实物方向。页面会跟随浏览器工具栏、屏幕旋转和安全区域变化，不需要手动缩放或选择机型。

仅在可信网络使用测试编号，局域网试用使用明文 HTTP，只接受所选网卡的同网段连接。请勿做公网端口转发。结束时按 Ctrl+C 停止，需要恢复仅本机访问时运行 `npm run demo`。

## 阿里云 Ubuntu 部署

### 通过现有 Nginx 接入

按 [roulette 系统部署手册](DEPLOY-SHARED-NGINX.md)准备文件、启动应用并验收。工作人员访问 `https://公网IPv4:21425/`，网页、API 和 WebSocket 共用同一入口。应用通过 Docker 专网 `df3-ingress` 提供服务，主机不发布 3000 端口。

| 位置 | 操作 |
|---|---|
| 本机源码目录 | `sh scripts/prepare-upload.sh` 在上级目录生成 `df3-upload` 和校验清单。目标已存在时停止。 |
| 服务器上的项目目录 | `sh scripts/df3.sh` 支持 `init`、`check`、`build`、`start`、`status`、`stop` 和 `detach` |

共用模式请使用上述脚本，跳过下面的独立入口配置。确认应用使用正式卷后转至[现场操作](#现场操作)。

### 单独部署的 HTTPS 入口

本例使用一次随机选定的 **21425** 作为 HTTPS 入口。重启后地址保持不变，无需自有域名或监听 443。Docker 只监听主机 `127.0.0.1:3000`，不要在安全组开放 3000。

**中国内地访问。** [Let’s Encrypt 的兼容性说明](https://letsencrypt.org/zh-cn/docs/certificate-compatibility/)列出支持 ISRG 根证书的操作系统和浏览器。中国内地的现代手机通常能验证完整证书链，实际还取决于设备、浏览器、系统时间和网络能否访问该 IP 与端口。建议使用更新过的系统浏览器。阿里云实例在中国内地时，部署前应向阿里云核实该用途的[接入及备案要求](https://help.aliyun.com/zh/icp-filing/basic-icp-service/user-guide/icp-filing-server-access-information-check)。证书签发成功不代表网络或接入条件已满足。

登录编号和会话信息必须通过 [HTTPS](https://cheatsheetseries.owasp.org/cheatsheets/Transport_Layer_Security_Cheat_Sheet.html) 传输。正式环境保持 `COOKIE_SECURE=true`。[浏览器的 Cookie 不按端口隔离](https://www.rfc-editor.org/rfc/rfc6265.html#section-8.5)，不要与不受信任的应用共用同一主机地址。

### 启动应用

在 Ubuntu 上安装 [Docker Engine 和 Compose](https://docs.docker.com/engine/install/ubuntu/)。上传本目录中的源码、配置模板和 README。不要上传 `.env`、`.env.preview`、`data/` 或 `node_modules/`。进入包含 `compose.yaml` 的目录执行以下命令。

```sh
umask 077
cp -n .env.example .env
chmod 600 .env
nano .env
```

填写 `STAFF_A_CODE` 和 `STAFF_B_CODE`，两组编号须不同，仅含英文字母和数字。长度自定，保留前置零，区分大小写。建议分别用 `openssl rand -hex 12` 生成。使用下方 Nginx 样例时设 `TRUST_PROXY=true`，由代理覆盖 X-Real-IP。

```sh
docker compose config --quiet
docker compose up -d --build --wait
curl -fsS http://127.0.0.1:3000/health
```

构建阶段需要访问 npm 仓库以安装锁定的依赖。若无法访问 Docker Hub，可改用 `docker compose build --build-arg NODE_IMAGE=public.ecr.aws/docker/library/node:24-bookworm-slim app`，再运行 `docker compose up -d --no-build --wait`。

### 用 Let’s Encrypt 签发公网 IP 证书

需要固定公网 IPv4、Nginx 和 [Certbot 5.4 或更高版本](https://letsencrypt.org/2026/03/11/shorter-certs-certbot)。先用 `certbot --version` 核对。服务器须可出站访问 ACME 服务的 HTTPS。安全组和主机防火墙要允许以下入站连接。

| TCP 端口 | 用途 | 范围 |
|---|---|---|
| 21425 | 工作人员访问网页，接入方调用 API | 验证现场 Wi-Fi、手机流量及接入方出站网络 |
| 80 | [HTTP-01 验证](https://letsencrypt.org/zh-cn/docs/challenge-types/#http-01-challenge) | 签发及续期时需要公网可达，仅开放验证目录 |
| 3000 | roulette 系统应用服务 | 保持本机回环，公网不开放 |

不需要入站 443。若 80 也不可用，21425 不能替代 80 完成验证，IP 地址亦不能使用 DNS-01。此时先解决验证端口的可用性，勿将服务改为公网 HTTP。

在处理该 IP 的 80 端口 Nginx 站点内开放验证路径，根目录与 Certbot 的 `-w` 参数一致。不要代理到应用服务。以下是新站点示例，如已使用 80 端口，只合并 `location` 到对应站点。保存到 Nginx 已加载的配置目录，执行 `sudo nginx -t && sudo systemctl reload nginx`。

```nginx
server {
    listen 80;
    server_name 替换为服务器公网IPv4;
    location ^~ /.well-known/acme-challenge/ {
        root /var/www/html;
        try_files $uri =404;
    }
    location / { return 404; }
}
```

先演练验证。若失败，检查公网 IP、主机防火墙、安全组、80 端口站点匹配及出站连接。

```sh
PUBLIC_IP='替换为服务器公网IPv4'
sudo mkdir -p /var/www/html/.well-known/acme-challenge
sudo certbot certonly --dry-run --webroot -w /var/www/html --preferred-profile shortlived \
  --ip-address "$PUBLIC_IP" --cert-name df3-ip
```

[IP 证书有效期为 160 小时](https://letsencrypt.org/2026/01/15/6day-and-ip-general-availability)。建议于 2026 年 12 月 24 或 25 日正式签发，核实 **12 月 28 日 00:00（UTC+8）** 前不会过期。已有证书以线上实际到期时间为准。测试证书不能用于现场。

```sh
sudo certbot certonly --webroot -w /var/www/html --preferred-profile shortlived \
  --ip-address "$PUBLIC_IP" --cert-name df3-ip
sudo install -m 644 nginx.conf.example /etc/nginx/conf.d/df3.conf
sudo nginx -t && sudo systemctl reload nginx
```

[Nginx 示例](nginx.conf.example) 中的 `map` 放在 `http` 上下文中。保留 `Host` 的端口及 WebSocket 升级头。网页与 `wss://公网IPv4:21425/ws` 共用同一个 HTTPS 入口，无需增加端口。

保留 80 验证路径，确认 [Certbot 自动续期](https://eff-certbot.readthedocs.io/en/stable/using.html#automated-renewals) 已启用，设置续期后重载 Nginx。若线上证书无法覆盖活动，提前完成正式续期并复测，演练不会替换证书。

```sh
sudo mkdir -p /etc/letsencrypt/renewal-hooks/deploy
printf '%s\n' '#!/bin/sh' 'nginx -t && systemctl reload nginx' | sudo tee /etc/letsencrypt/renewal-hooks/deploy/df3 >/dev/null
sudo chmod 755 /etc/letsencrypt/renewal-hooks/deploy/df3
systemctl list-timers --all | grep certbot
sudo certbot renew --cert-name df3-ip --dry-run --run-deploy-hooks
```

### 开场前检查

在另一台有 Node.js 24 的电脑上，用实际公网 IPv4 运行 `node scripts/check-https.js 公网IPv4 21425`。脚本不需要登录编号，会核对证书链、IP、签发方、活动截止时间及 roulette 系统首页。更换外部端口时同步调整 [Nginx 配置](nginx.conf.example)、安全组、防火墙、网址及检查命令。`APP_PORT` 只控制 Docker 的本机端口，修改后需要同步调整 `proxy_pass`。

12 月 26、27 日开场前，在实际使用的手机上分别通过现场 Wi-Fi 和移动网络打开网址。检查无证书警告、主控可登录、查询人员可以查看记录和标记派发，不能取消标记或访问统计。不要忽略浏览器警告，也不要在正式库创建测试局。

## 现场操作

1. 使用主控权限点「开始新局」或「开下一局」，进入登记。系统只记录开奖时间。开奖前显示当日下一个可用局号，跨午夜时自动更新，保留本局下注。**确认开奖时才确定日期和局号**，按服务器 UTC+8 时间每天从第 1 局开始。补记派奖不改变局号。
2. 每人每局限一枚蓝莓币、一个位置。先在画布上选位置。点按单号或外区，拖到共边数字选两号，拖到相邻对角选四号。按住时金色标出所选格，滑出画布再松手可取消。
3. 松手后在弹窗核对位置，用数字键填写玩家编号，点「提交」才保存。「取消」不登记。编号限 1 至 3 位，7、07、007 都按 007 登记，0、00、000 都按 000 登记。两天共用编号，多人可以同选。重复编号会提示原下注位置。电脑可用键盘和回车键。
4. 看到「已保存」后可直接选下一位的位置。顶部显示本局总人数，画布上的圆标显示各位置已登记的人数。单号和外区用黄色，相邻两号用绿色，四号交点用粉色。可直接在标记上点选或拖动。修改或撤销后人数随之更新。刷新、重新登录或服务重启后会恢复已提交的下注、本局阶段和人数标记，尚未提交的输入不保留。
   - 最近一笔可快速撤销。点「登记记录」可逐笔修改编号、重选位置或撤销。「全部撤销」仅在「登记记录」内，核实局号和笔数后才能清空本局，确认后不可恢复。若其他设备已更新本局，需要重新核对。
5. 点「提交核对」，对照实物核查币数。直接点画布上的人数标记，所选位置会高亮，提示区按登记顺序显示该位置的玩家编号。人数多时左右滑动编号，点另一标记切换，再点原标记收起。手机仍可点「清单」查看全部位置。必要时「返回修改」，核对无误后点「确认封盘」。**封盘后无法改注。**
6. 实体转盘无效转动时留在本局重转。小球停稳后选择落号，确认前可重选。**每确认一次开奖计 1 局，确认后无法改号。** 无人中奖也保留落号、下注名单和 0 分结果，无需派奖。开奖后可直接开下一局。
7. 「历史与派奖」默认列出今天最近 10 局。点击局次查看中奖名单、派发状态和未命中玩家。按局号、日期和状态筛选，可单独查看无人中奖的局次。日期及局号以确认开奖为准。

### 查询和确认派发

以下操作仅适用于可手动处理的明细。自动处理中和待核对的记录显示状态，不参与全选。手动核对使用完整局号（如 `20261226-501`）和三位玩家编号。

1. 输入 3 位玩家编号后自动查询。短编号可点「查询」补齐前置零。开始改编号时，旧结果立即停止接受派发操作。
2. 顶部「全部待派」汇总所选单日该玩家的全部待派奖励，包括第 10 局之后的记录。默认今天，查昨日须手动选日期。「全部日期」用于浏览历史，查玩家待派时回到今天。局号和状态筛选只影响历史明细。
3. 查询玩家时默认全选，可取消个别勾选。也可从历史记录中勾选同一玩家、同一开奖日的奖励，支持跨页。两处勾选同步，点记录只改变选择。新中奖的记录不会自动加入当前批次。
4. 核对底栏的玩家编号、日期、笔数和积分，点一次「确认派发」即可标记。点底栏左侧可展开各局明细。成功后底栏就地显示「本次应转」，可继续查看历史或切页。例如 3 笔共 63 分，去掉 9 分后，本次应转 54 分，剩余待派 9 分。
5. **按「本次应转」用外部工具转分。** 核实到账后点「下一位」，系统回到今天并聚焦编号输入框。也可直接改编号或勾选下一批。点 × 仅收起结果，保留当前查询。刷新或中断后先核对外部工具，避免重复转分。
6. 两台设备提交重叠记录时，先成功的一批生效。另一批整体不写入，核对更新后的明细再决定是否继续。网络超时会按本次请求查证结果，不自动重送。结果未查明、离线或标记已变更时暂停转分。
7. 只有主控能逐笔取消已派发标记，须二次确认。取消不会撤回外部积分。点时钟查看操作时间、权限和状态变化。共用编号只能区分权限，无法单凭日志识别个人。

### 数据统计与对账

主控可选择今天、全部日期或自定义起止日期，按 UTC+8 计算，包含首尾两天。独立玩家和待派人数在整个范围内去重。每人每局限一枚币，参与人次也等于消耗币数。次日补记派发仍计入原开奖日。返回派奖页时，系统重新核对所保留的勾选。点「核对全部记录」检查所有开奖局次的应发、已派、待派及最新操作记录。发现不一致时请暂停相关派发，核对该局明细。

### 计分规则

| 位置 | 数量 | 命中积分 |
|---|---:|---:|
| 单号，含独立的 0 和 00 | 38 | 36 |
| 相邻两号 | 57 | 18 |
| 四号交点 | 22 | 9 |
| 红、黑、单、双、小 1–18、大 19–36 | 6 | 2 |

0 和 00 仅命中各自单号。奖励已含原币对应的 1 分，未命中得 0 分。

## 同步、登录和运行维护

- 登录有效期 12 小时，最后 15 分钟会提醒。点顶部状态点可查看最后同步时间及登录到期时间。退出或会话过期会关闭实时连接。服务重启后需重新登录。每个来源地址一分钟内累计输错 8 次会暂时限制登录，同一出口的设备可能共用限额。
- WebSocket 在写入成功后通知页面重新查询。不同设备独立保留查询条件。临时断开时改用每两秒的定时查询，连接正常时低频检查。回到前台、重连和跨日时核对最新记录。橙点表示定时同步，红点表示数据可能过期，恢复前暂停操作。
- 每天按 500 局设计，没有硬编码日期或局数上限。生产环境保持单实例，保持 `DATA_VOLUME` 与 `/app/data` 挂载不变，默认卷为 `df3_scoring_data`。更新代码后运行 `docker compose up -d --build --wait`。更换登录编号后可用 `docker compose up -d --force-recreate --wait`。
- 容器重建会继续使用原卷。旧数据库首次启动时自动升级，保留原下注、落号、奖励、派发记录和未完成局。**不要对正式项目执行 `docker compose down -v`。** 删除或损坏数据卷后，项目没有内建工具找回记录。`/health` 检查数据库可读和磁盘是否仍有可用空间。
- 本机直接运行 `npm start` 会读取 `.env`，默认地址 `127.0.0.1:3000`，数据库 `data/df3.sqlite`。仅限本机 HTTP 调试时设置 `COOKIE_SECURE=false`。部分 Node 24 版本会提示内置 SQLite 仍为实验性功能。

## 验收测试

测试使用内存库、临时目录或独立的 Docker 测试卷。浏览器测试另需 Playwright、Chromium 和 WebKit，可用 `npm install --no-save playwright` 及 `npx playwright install chromium webkit` 准备。指定现有 Chromium 时设置 `CHROMIUM_PATH`。

| 命令 | 核对内容 |
|---|---|
| `npm test` | 计分、跨日、权限、并发提交、WebSocket、自动轮询、重启恢复、部分成功、手动切换及冲突隔离 |
| `node test/delivery.cjs` 或 `WEBKIT=1 node test/delivery.cjs` | iPhone 12 下自动开关、混合待派、冲突核实、到账与实时同步 |
| `node test/activity.mjs` | 两天各 500 局，每局 50 人。核对 5 万笔记录、500 笔批量派发及对账 |
| `node test/browser.cjs` | 电脑与手机布局，触控、核对、封盘、开奖、跨页选择及派发 |
| `node test/iphone.cjs` | WebKit 的 iPhone 12 竖屏、横屏、安全区、刷新与跨日 |
| `node test/payout.cjs` 或 `WEBKIT=1 node test/payout.cjs` | 三台设备查询、部分派发、竞争提交、响应丢失、重连、午夜换日 |
| `node test/docker-smoke.mjs` | 临时容器重建后核对局号、派发状态与持久化。可设 `NODE_IMAGE`、`TEST_PORT` |
