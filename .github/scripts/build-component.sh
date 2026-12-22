#!/usr/bin/env bash
set -euo pipefail
[[ "$GITHUB_REF" == refs/heads/main && "$REV" =~ ^[0-9a-f]{40}$ ]]
[[ "$(git rev-parse HEAD)" == "$REV" && "$(uname -m)" == x86_64 ]]
context=bot/baibot
for file in Dockerfile strict-room-mentions.patch sakana-context.patch sakana-summary.patch .dockerignore; do
  test -f "$context/$file"
  test ! -L "$context/$file"
done
# 构建上下文只允许正式配方、补丁及白名单本身，不接角色卡或运行产物。
printf '*\n!Dockerfile\n!strict-room-mentions.patch\n!sakana-context.patch\n!sakana-summary.patch\n' | cmp -s - "$context/.dockerignore"
version="$(sed -n 's/^ENV BAIBOT_VERSION=//p' "$context/Dockerfile")"
[[ "$version" =~ ^[0-9.]+-tavern\.[0-9]+$ ]]
tag="$IMAGE"
docker buildx build --platform linux/amd64 --load --progress plain \
  --label "org.opencontainers.image.source=https://github.com/ixiaoyy/parallellines-entertainment" \
  --label "org.opencontainers.image.revision=$REV" \
  --label "space.pingxingxian.component.revision=$REV" --tag "$tag" "$context"

test "$(docker image inspect --format '{{.Os}}/{{.Architecture}} {{.Config.User}}' "$tag")" = 'linux/amd64 65532:65532'
test "$(docker image inspect --format '{{json .Config.Entrypoint}}' "$tag")" = '["/app/baibot"]'
docker image inspect --format '{{json .Config.Env}}' "$tag" | jq -e 'all(.[]?; startswith("PATH="))' >/dev/null
# 不挂载主机文件或连网：执行真实二进制版本入口，但不启动 Bot 会话或模型请求。
docker run --rm --network none --read-only --cap-drop ALL \
  --security-opt no-new-privileges=true --entrypoint /bin/sh "$tag" -eu -c '
    test "$(id -u):$(id -g)" = 65532:65532
    test "$(ls -A /app)" = baibot
    test -x /app/baibot
    test -f /usr/share/doc/tavern-baibot/LICENSE
    test ! -e /role && test ! -e /data && test ! -e /run/secrets
    test "$(/app/baibot --version)" = "$1"
  ' _ "baibot $version"
