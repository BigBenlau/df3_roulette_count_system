# roulette 系统部署手册

适用于已有 Nginx HTTPS 入口的 Ubuntu 服务器。本文介绍 roulette 系统的准备、启动、验收和停用。独立搭建入口的步骤见 [README](README.md#单独部署的-https-入口)。

脚本路径、容器名、网络名和数据卷名沿用现有部署标识。执行命令时请保留原拼写，以免误用新的空卷。升级自动派奖接口时，请按[更新步骤](#自动派奖接入与更新)核对轮询密钥的变量名。

## 1. 确认接入条件

| 项目 | 所需设置 |
| --- | --- |
| 访问地址 | `https://公网IPv4:21425/`，证书覆盖该公网 IP |
| 反向代理 | 将 `/`、`/api/` 和 `/ws` 转发到 `http://df3-app:3000`，保留原始路径 |
| WebSocket | 保留含端口的 Host 和浏览器 Origin，转发 Upgrade 和 Connection 请求头 |
| 工作人员会话 | 向应用转发 `df3_session` 和 `df3_device`。两者均为 64 位小写十六进制值，分别校验并转发，保留登录响应中的两个 Set-Cookie。用实际客户端地址覆盖 X-Real-IP。 |
| 自动派发 | 保留 POST 路径、JSON 正文、Content-Type 及 `X-Roulette-Key`。服务间轮询无需 Cookie。不要缓存响应或将密钥写入日志。 |
| 网络 | 由网关提供 Docker 内部网络 `df3-ingress`，Compose 网络键为 `df3_net`。主机不发布 3000，外网只按需放行 TCP 21425 |
| 持久化 | 应用容器内 `/app/data` 用独立 SQLite 卷，正式卷默认为 `df3_scoring_data` |

服务器需安装 Docker 和支持 [`!override`](https://docs.docker.com/reference/compose-file/merge/#replace-value) 的 Compose 2.24.4 或更高版本。以下示例使用 `/home/admin/df3`，请按实际目录调整。每次执行一组命令，报错时先核对原因。

## 2. 本机准备文件

在 roulette 系统的源码目录执行下列命令。已有经核验的上传目录可跳过生成步骤。

```sh
sh scripts/prepare-upload.sh
cd ../df3-upload
```

将 `df3-upload` 整个目录通过已有的安全通道传到服务器的 `/home/admin/`，保留隐藏文件 `df3/.dockerignore`。请勿上传本机 `.env`、`.env.preview`、数据库、依赖目录或私钥。

## 3. 服务器核验文件

```sh
cd /home/admin/df3-upload
sha256sum -c SHA256SUMS
docker compose version
docker volume ls --filter name=df3
df -h /home/admin
```

所有文件都应显示 OK。仅首次安装时复制目录。如果已有项目目录或数据卷，先核对现有版本及卷名，保留原配置和数据。

```sh
test ! -e /home/admin/df3 && cp -R df3 /home/admin/df3
cd /home/admin/df3
```

## 4. 初始化并构建

```sh
sh scripts/df3.sh init
sh scripts/df3.sh check
sh scripts/df3.sh build
```

`init` 只创建权限为 600 的 `.env`，不会覆盖原文件。需要自定义时，在私密终端编辑该文件。主控使用 `STAFF_A_CODE`，查询与派奖使用 `STAFF_B_CODE`，两组编号必须不同，只能使用英文字母和数字。不要分享完整配置或终端截图。

后续使用 `sh scripts/df3.sh` 管理应用。脚本会加载 `compose.gateway.yaml`，启用安全 Cookie、代理来源校验及内部网络。仅加载 `compose.yaml` 会遗漏这些设置。

## 5. 启动演练环境

入口就绪后检查网络，`docker network inspect` 应输出 `true`。启动脚本会核对专网与发布 21425 的 `gateway` 服务属于同一个 Compose 项目。使用独立演练卷测试，避免在正式库留下不可修改的开奖记录。

```sh
cd /home/admin/df3
docker network inspect df3-ingress --format '{{.Internal}}'
DATA_VOLUME=df3_rehearsal sh scripts/df3.sh start
sh scripts/df3.sh status
```

容器应为 healthy。仅有 `3000/tcp` 表示容器内端口，主机不应出现 3000 的端口映射。使用下列命令读取当前数据卷，演练时应显示 `df3_rehearsal`。

```sh
APP_ID=$(docker compose -p df3 -f compose.yaml -f compose.gateway.yaml ps -q app)
docker inspect --format '{{range .Mounts}}{{if eq .Destination "/app/data"}}{{.Name}}{{end}}{{end}}' "$APP_ID"
```

## 6. 验收入口和手机操作

确认入口已向工作人员网络放行 TCP 21425。在另一台装有 Node.js 24 的电脑上进入 roulette 系统的源码目录，执行 `read` 后输入服务器的公网 IPv4。

```sh
read -r PUBLIC_IP
node scripts/check-https.js "$PUBLIC_IP" 21425
```

检查程序会核对证书链、IP、签发方、到期时间及 roulette 系统首页。2026 年 12 月 26 日和 27 日活动开始前，确认有效期覆盖至 12 月 28 日 00:00（UTC+8）。证书更新后再执行一次。

1. 在 iPhone 12 Safari 分别使用现场 Wi-Fi 和移动网络打开 `https://公网IPv4:21425/`，确认无证书警告。
2. 一台主控、两台查询设备登录。确认同步状态正常。浏览器网络面板的 `/ws` 应返回 101，橙点表示正在定时查询。
3. 在演练卷登记、刷新并核对人数字段，分别开一局无人中奖和一局有人中奖。两台查询设备应同步更新，同一笔派奖只能成功确认一次。演练期间不进行实际转分。
4. 在演练卷的全手动模式标记一笔测试奖励，保留「待转分」。记下设备短编号，退出后用同一浏览器和同一权限重新登录。核对短编号未变且「本机待核实转分」能找回原批次。演练完成后由主控核对并撤销未转分的测试标记。

**旧网关兼容性。** 若网关只转发 `df3_session`，网页仍可登录，但重新登录时可能丢失原设备关联。登录请求即使没有会话，也要能单独转发有效的 `df3_device`。不要直接放行同一主机上的全部 Cookie。现场若找不到原批次，先由主控在「数据统计 → 积分派发 → 全部设备待核实转分」核对，不能重新加分。此限制与自动派发接口的鉴权无关。

## 7. 切换正式卷

结束演练后执行以下命令。若直接使用正式环境，跳过第一条 `detach`，只执行启动和检查。

```sh
cd /home/admin/df3
DATA_VOLUME=df3_rehearsal sh scripts/df3.sh detach
sh scripts/df3.sh start
sh scripts/df3.sh status
```

重新执行第 5 步的卷名检查，应显示 `df3_scoring_data` 或已配置的正式卷名。所有设备重新登录，正式库只做查询核对。

## 自动派奖接入与更新

沿用 HTTPS 21425、现有证书和专网。双方无需新增入站端口，应用的 3000 端口继续留在专网。若已限制来源，请允许接入方的出站 IP 访问 TCP 21425，并确保代理转发 `X-Roulette-Key`。请从接入方实际运行环境验证连通性。

### 已安装实例

只更新 Markdown 文档和 OpenAPI 文件无需重建应用。更新应用代码时，请在没有进行现场操作时进入已有仓库，先核对当前卷、分支及工作区。保留私有 `.env`，不要重新运行 `init`。下列启动命令使用 `.env` 的卷，如正在演练，需显式使用第 5 节的 `DATA_VOLUME=df3_rehearsal` 前缀。

```sh
cd /home/admin/df3_roulette_count_system
git status --short --branch
docker inspect --format '{{range .Mounts}}{{if eq .Destination "/app/data"}}{{.Name}}{{end}}{{end}}' df3-app-1
git pull --ff-only origin main
```

应用只读取 `ROULETTE_REWARDS_KEY` 作为轮询密钥。已正确配置的实例无需编辑 `.env`。首次配置或仍使用旧变量名时，用 `nano .env` 编辑服务器上的私有配置，合规的密钥值可以保留。登录编号和数据卷保持原样。

首次接入时在私密终端运行 `openssl rand -hex 32`，将生成的值填入 `ROULETTE_REWARDS_KEY=` 右侧。只保留一行该配置，留空会关闭轮询。密钥区分大小写，长度为 32 至 128 位，只允许英文字母、数字、下划线或连字符，不能与登录编号相同。通过私密渠道交给接入方。测试和正式环境的密钥、数据卷和账本分别隔离。不要将密钥写入 Git 或日志。

```sh
chmod 600 .env
sh scripts/df3.sh check
sh scripts/df3.sh build
sh scripts/df3.sh start
sh scripts/df3.sh status
```

再次核验卷名，确认容器 healthy。应用代码更新需要执行 build 和 start。仅更换密钥时可跳过 build，执行 start 让 Compose 重新创建配置有变的应用。只执行 restart 不加载新环境变量。重建后工作人员重新登录。升级前请核清旧版已标记但尚未手动转分的记录。首次启动自动升级到 SQLite 数据结构版本 4，保留旧记录，不为历史标记生成新批次。旧程序会拒绝此版本。重建后可在主控的「数据统计」中核对未完成批次、警报及自动任务。

### 检查与启用

先在服务器确认容器已加载非空密钥。以下命令只显示是否配置，不输出密钥，也不会领取奖励。

```sh
docker exec df3-app-1 node -e 'console.log(process.env.ROULETTE_REWARDS_KEY ? "已配置" : "未配置")'
```

接入方仍使用请求头 `X-Roulette-Key`，值与服务器的 `ROULETTE_REWARDS_KEY` 相同。新流水号格式为 `roulette-<完整局号>-<三位玩家编号>`，例如 `roulette-20261226-501-007`。

更新应用后，从未交付的待派奖励会自动使用新前缀。如果旧版本曾交付奖励但尚未收到确认，系统保留原流水号并暂停该笔重试。主控在「数据统计 → 积分派发」核对标有「旧流水号待核对」的记录。已完成的记录保持不变。

1. 仅在隔离测试环境，由主控确认全手动模式。让接入方携带 `X-Roulette-Key`，以 `application/json` 向 `https://公网IPv4:21425/api/v1/rewards/poll` POST `{}`。预期 HTTP 200 和 `{"round":null}`。主控打开「数据统计 → 积分派发」刷新验证最近成功轮询。**在自动模式发送空对象也会领取任务**，不要用作健康检查。正式站无需为了检查连接而切换模式。共用入口使用容器健康状态检查存活，网关可能不对外开放 `/health`。
2. 401 表示密钥不匹配或请求头未送达。403 且返回 `poll_disabled` 表示应用未加载非空密钥，请检查变量名和容器配置。404 先核对路径及部署版本。系统只显示本次进程最近一次成功轮询，超过 30 秒会提示连接异常。重启保留原有模式及任务，移除密钥仅关闭接口，不会释放在途记录。停用应先由主控切换全手动。
3. 在隔离卷和独立模拟账本中启用自动，按[联调清单](docs/rewards/README.md#8-双方联调验收表)验证断线、丢包、重复上报、未到账和模式切换。演练与正式服务可能共用同一访问地址。切换前停止演练轮询，分别核对数据卷、密钥和接入方账本，避免模拟程序领取正式任务。正式站由主控核对现有模式，首次启用时确认接入方已就绪。停用前核对在途项目和外部账本。

## 8. 暂停和收场

短暂停用执行 `sh scripts/df3.sh stop`，恢复执行 `sh scripts/df3.sh start`。活动结束后先完成派奖核对，关闭 21425 的外部访问，再移除应用容器。

```sh
cd /home/admin/df3
sh scripts/df3.sh detach
docker volume ls --filter name=df3
```

`detach` 会保留数据卷。**不要执行 `down -v` 或删除正式卷。**

## 常见问题

| 现象 | 处理 |
| --- | --- |
| 网络检查失败 | 核对 `df3-ingress` 是否为内部网络、网关是否已接入。勿直接向外开放 3000。 |
| 入口返回 502 | 运行 `sh scripts/df3.sh status`，确认应用健康及 `df3-app:3000` 可达。应用重建后等待 Docker DNS 更新再试。 |
| 手机连不上 | 核对公网 IPv4、21425、证书有效期和防火墙来源，分别使用 Wi-Fi 与移动网络验证。 |
| 只能轮询 | 检查 `/ws` 的响应、Host 端口、Origin、升级头和浏览器的内容安全策略，重新登录后复核。 |
