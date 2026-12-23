# DF3 计分台部署手册

适用于已有 Nginx HTTPS 入口的 Ubuntu 服务器。本文只介绍 DF3 应用的准备、启动、验收和停用。独立搭建入口的步骤见 [README](README.md#单独部署的-https-入口)。

## 1. 确认接入条件

| 项目 | DF3 所需设置 |
| --- | --- |
| 访问地址 | `https://公网IPv4:21425/`，证书覆盖该公网 IP |
| 反向代理 | 将 `/`、`/api/` 和 `/ws` 转发到 `http://df3-app:3000`，保留原始路径 |
| WebSocket | 保留含端口的 Host 和浏览器 Origin，转发 Upgrade 和 Connection 请求头 |
| 会话 | 只向应用转发 `df3_session`，用实际客户端地址覆盖 X-Real-IP |
| 网络 | 由网关提供 Docker 内部网络 `df3-ingress`，Compose 网络键为 `df3_net`。主机不发布 3000，外网只按需放行 TCP 21425 |
| 持久化 | 应用容器内 `/app/data` 用独立 SQLite 卷，正式卷默认为 `df3_scoring_data` |

服务器需安装 Docker 和支持 [`!override`](https://docs.docker.com/reference/compose-file/merge/#replace-value) 的 Compose 2.24.4 或更高版本。以下示例使用 `/home/admin/df3`，请按实际目录调整。每次执行一组命令，报错时先核对原因。

## 2. 本机准备文件

在 DF3 源码目录执行下列命令。已有经核验的上传目录可跳过生成步骤。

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

所有文件都应显示 OK。仅首次安装时复制目录。如果已有 DF3 目录或数据卷，先核对现有版本及卷名，保留原配置和数据。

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

确认入口已向工作人员网络放行 TCP 21425。在另一台装有 Node.js 24 的电脑上进入 DF3 源码目录，执行 `read` 后输入服务器的公网 IPv4。

```sh
read -r PUBLIC_IP
node scripts/check-https.js "$PUBLIC_IP" 21425
```

检查程序会核对证书链、IP、签发方、到期时间及 DF3 首页。2026 年 12 月 26 日和 27 日活动开始前，确认有效期覆盖至 12 月 28 日 00:00（UTC+8）。证书更新后再执行一次。

1. 在 iPhone 12 Safari 分别使用现场 Wi-Fi 和移动网络打开 `https://公网IPv4:21425/`，确认无证书警告。
2. 一台主控、两台查询设备登录。确认同步状态正常。浏览器网络面板的 `/ws` 应返回 101，橙点表示正在定时查询。
3. 在演练卷登记、刷新并核对人数字段，分别开一局无人中奖和一局有人中奖。两台查询设备应同步更新，同一笔派奖只能成功确认一次。演练期间不进行实际转分。

## 7. 切换正式卷

结束演练后执行以下命令。若直接使用正式环境，跳过第一条 `detach`，只执行启动和检查。

```sh
cd /home/admin/df3
DATA_VOLUME=df3_rehearsal sh scripts/df3.sh detach
sh scripts/df3.sh start
sh scripts/df3.sh status
```

重新执行第 5 步的卷名检查，应显示 `df3_scoring_data` 或已配置的正式卷名。所有设备重新登录，正式库只做查询核对。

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
