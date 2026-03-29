#!/bin/bash
# ============================================================
#  听写小助手 - 一键部署脚本
#  用法: ./deploy.sh
#  目标: 120.79.95.108:8080 → /data/app/tingxie
# ============================================================

set -e

SERVER="120.79.95.108"
USER="root"
APP_DIR="/data/app/tingxie"
PORT=8080
REPO="https://github.com/yupengfei1209/tingxie.git"

echo "🚀 开始部署听写小助手..."
echo "   服务器: $SERVER"
echo "   目录:   $APP_DIR"
echo "   端口:   $PORT"
echo ""

ssh $USER@$SERVER << 'REMOTE_SCRIPT'
set -e

APP_DIR="/data/app/tingxie"
PORT=8080
REPO="https://github.com/yupengfei1209/tingxie.git"

# 1. 创建目录
echo "📁 创建应用目录..."
mkdir -p /data/app

# 2. 克隆或更新代码
if [ -d "$APP_DIR/.git" ]; then
    echo "📥 更新代码 (git pull)..."
    cd $APP_DIR
    git pull origin main
else
    echo "📥 克隆代码..."
    rm -rf $APP_DIR
    git clone $REPO $APP_DIR
    cd $APP_DIR
fi

# 3. 停掉旧进程
echo "🔄 停止旧服务..."
PID=$(fuser $PORT/tcp 2>/dev/null | tr -d ' ' || true)
if [ -n "$PID" ]; then
    kill -9 $PID 2>/dev/null || true
    echo "   已停止旧进程 PID=$PID"
else
    echo "   无旧进程"
fi

# 4. 启动 HTTP 服务
echo "🌐 启动 HTTP 服务 (端口 $PORT)..."
cd $APP_DIR
nohup python3 -m http.server $PORT --bind 0.0.0.0 > /tmp/tingxie.log 2>&1 &
NEW_PID=$!
echo "   服务已启动 PID=$NEW_PID"

# 5. 验证
sleep 1
if curl -s -o /dev/null -w "%{http_code}" http://localhost:$PORT/index.html | grep -q "200"; then
    echo ""
    echo "✅ 部署成功！"
    echo "   访问地址: http://120.79.95.108:$PORT"
else
    echo ""
    echo "⚠️  服务可能未正常启动，请检查 /tmp/tingxie.log"
fi
REMOTE_SCRIPT

echo ""
echo "🎉 部署完成！"
echo "   👉 http://$SERVER:$PORT"
