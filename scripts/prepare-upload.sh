#!/bin/sh
# 只在开发电脑执行。默认仅收集 DF3 源文件，不读取 .env、私有数据或 Git 内容。
set -eu
cd -P -- "$(dirname -- "$0")/.."
gateway_root=${1:-}
out=${2:-../df3-upload}
if test -n "$gateway_root"; then
    for file in compose.yml gateway.sh nginx.conf; do
        test -f "$gateway_root/deploy/df3/$file" || { echo "缺少网关文件 $file" >&2; exit 1; }
    done
fi
mkdir -m 0700 "$out"
mkdir -p "$out/df3/public" "$out/df3/scripts" "$out/df3/docs/rewards"
for file in Dockerfile .dockerignore compose.yaml compose.gateway.yaml package.json package-lock.json \
    server.js store.js rewards.js protocol.js README.md DEPLOY-SHARED-NGINX.md scripts/df3.sh scripts/check-https.js \
    docs/rewards/README.md docs/rewards/reference.md docs/rewards/client.mjs docs/rewards/openapi.yaml \
    public/index.html public/app.js public/board.js public/history.js public/delivery.js public/ui.js public/rules.js \
    public/styles.css public/icons.svg public/brand.svg public/winter.jpg; do
    install -m 0644 "$file" "$out/df3/$file"
done
if test -n "$gateway_root"; then
    mkdir "$out/gateway-addon"
    for file in compose.yml gateway.sh nginx.conf; do
        install -m 0644 "$gateway_root/deploy/df3/$file" "$out/gateway-addon/$file"
    done
fi
cd "$out"
chmod 0755 df3/public df3/scripts
if command -v sha256sum >/dev/null; then
    checksum() { sha256sum "$@"; }
else
    checksum() { shasum -a 256 "$@"; }
fi
find . -type f ! -name SHA256SUMS -print | LC_ALL=C sort | while IFS= read -r file; do
    checksum "$file"
done > SHA256SUMS
echo "待上传目录 $(pwd)"
