#!/usr/bin/env bash
# 手势魔法 MVP 本地启动脚本
# 必须走 http 服务：ES Modules 与 getUserMedia 在 file:// 下都会失败
set -euo pipefail
cd "$(dirname "$0")"
PORT="${PORT:-5173}"

echo "手势魔法 MVP  →  http://localhost:${PORT}/"
echo "调试面板      →  http://localhost:${PORT}/?debug=1"
echo "单手合成验证  →  http://localhost:${PORT}/?debug=1&simhand=1"
echo "双手合成验证  →  http://localhost:${PORT}/?debug=1&simtwo=1"
echo "仅键盘模式    →  http://localhost:${PORT}/?keyonly=1&debug=1"
echo "剑指方案切换  →  ?sword=strict（默认）/ middle / v"
echo "按 Ctrl+C 停止"
exec python3 -m http.server "${PORT}"
