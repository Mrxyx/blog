#!/bin/bash
set -e
cd -- "$(dirname -- "$0")"

# Finder 启动的终端不一定加载了 nvm。仅为本次发布切换 Node。
nvm_script="${NVM_DIR:-$HOME/.nvm}/nvm.sh"
if [[ -s "$nvm_script" ]]; then
  source "$nvm_script" --no-use
  nvm use --silent || { echo "请在博客目录中执行 nvm install"; exit 1; }
fi
if ! node -e 'const [major, minor] = process.versions.node.split("."); process.exit(major === process.argv[1] && Number(minor) >= 16 ? 0 : 1)' "$(cat .nvmrc)"; then
  echo "请在博客目录运行 nvm install，安装 Node 24.16 或更高的 24.x 版本。"
  exit 1
fi
if [[ ! -x node_modules/.bin/astro || ! -d node_modules/@fontsource/noto-sans-sc ]]; then
  echo "缺少项目依赖。请在博客目录运行 nvm use 和 npm ci 后重试。"
  exit 1
fi
exec node scripts/publish.js "$@"
