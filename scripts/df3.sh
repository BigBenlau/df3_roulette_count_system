#!/bin/sh
# 通过现有网关部署。所有操作使用同一项目名及两份配置，保留计分卷。
set -eu
cd -P -- "$(dirname -- "$0")/.."
umask 077
fail() { echo "$*" >&2; exit 1; }
compose() { docker compose -p df3 --env-file .env -f compose.yaml -f compose.gateway.yaml "$@"; }

case "${1:-}" in
    init)
        [ ! -e .env ] && [ ! -L .env ] || fail '.env 已存在，保留原有登录编号和数据卷。'
        main_code=$(openssl rand -hex 12)
        payout_code=$(openssl rand -hex 12)
        # 禁止覆盖并发创建的配置。终端不打印登录编号。
        set -C
        printf '%s\n' "STAFF_A_CODE=$main_code" "STAFF_B_CODE=$payout_code" \
            'ROULETTE_REWARDS_KEY=' 'DATA_VOLUME=df3_scoring_data' > .env
        echo '已创建私有 .env，登录编号仅在本机读取。'
        ;;
    check) compose config --quiet && echo 'DF3 配置通过。' ;;
    build) compose build app ;;
    start)
        # 核对专网归属与实际发布 21425 的网关一致，不依赖固定的项目名。
        owner=$(docker ps --filter network=df3-ingress --filter publish=21425/tcp \
            --filter label=com.docker.compose.service=gateway --format '{{.Label "com.docker.compose.project"}}')
        case "$owner" in ''|*[!a-z0-9_-]*) fail '未找到唯一的 21425 网关，请先检查入口。' ;; esac
        network=$(docker network inspect df3-ingress --format '{{.Internal}} {{index .Labels "com.docker.compose.project"}} {{index .Labels "com.docker.compose.network"}}')
        [ "$network" = "true $owner df3_net" ] || fail '请核对 df3-ingress 是否为当前网关的内部网络。'
        compose up -d --no-build --pull never --wait --wait-timeout 100 app
        ;;
    status) compose ps -a app ;;
    stop) compose stop app ;;
    detach) compose down ;;
    *) fail '用法：sh scripts/df3.sh init | check | build | start | status | stop | detach' ;;
esac
