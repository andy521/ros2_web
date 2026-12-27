#!/bin/bash
# =================================================================
# 机器人中控台 (Robot Control Console) 启动脚本
# =================================================================

# 获取脚本所在目录
SCRIPT_DIR="$( cd "$( dirname "${BASH_SOURCE[0]}" )" && pwd )"
WORKSPACE_DIR="$SCRIPT_DIR"
ROS_WORKSPACE="${ROBOT_WORKSPACE:-$HOME/xuegeros_ws}"

echo "---------------------------------------------------"
echo "正在启动机器人中控台..."
echo "工作目录: $WORKSPACE_DIR"
echo "---------------------------------------------------"

# 1. 检查并加载 Node.js 环境 (适配 WSL/NVM)
echo "检查 Node.js 环境..."
export NVM_DIR="$HOME/.nvm"
if [ -s "$NVM_DIR/nvm.sh" ]; then
    . "$NVM_DIR/nvm.sh"
    nvm use --silent default >/dev/null 2>&1 || true
fi

if [ ! -x "$(command -v node 2>/dev/null)" ]; then
    for candidate in \
        "$NVM_DIR/versions/node/"*/bin \
        "$HOME/.local/node/bin" \
        "$HOME/.local/bin" \
        "/usr/local/bin" \
        "/opt/node/bin"
    do
        if [ -x "$candidate/node" ]; then
            export PATH="$candidate:$PATH"
            break
        fi
    done
fi

if ! command -v node &> /dev/null; then
    echo "错误: 未检测到 Node.js。请确保已安装 Node.js (建议使用 NVM，版本 >= 20)。"
    exit 1
fi

# 2. 检查 ROS 2 依赖
echo "检查 ROS 2 依赖..."
if ! command -v ros2 &> /dev/null; then
    echo "提示: 未检测到 ROS 2 环境，尝试加载默认安装路径..."
    [ -f "/opt/ros/humble/setup.bash" ] && source /opt/ros/humble/setup.bash
fi

# 2.5 自动加载本地工作空间 (fail-fast: 工作空间缺失则立即退出)
if [ -f "$ROS_WORKSPACE/install/setup.bash" ]; then
    echo "发现工作空间，正在加载环境: $ROS_WORKSPACE"
    source "$ROS_WORKSPACE/install/setup.bash"
else
    echo "错误: 未能在 $ROS_WORKSPACE 找到 install/setup.bash。"
    echo "      请先执行 colcon build，或用环境变量 ROBOT_WORKSPACE 指定正确的工作空间路径。"
    exit 1
fi

# 2.6 WSL 兼容性设置
export QT_X11_NO_MITSHM=1
export LIBGL_ALWAYS_SOFTWARE=0 # 如果仿真崩溃，可尝试改为 1

if ! command -v ros2 &> /dev/null; then
    echo "错误: 依然无法加载 ROS 2 环境，请检查安装。"
    exit 1
fi

# 2.7 foxglove_bridge 检测 (fail-fast: 未安装则立即退出)
if ! ros2 pkg list | grep "foxglove_bridge" > /dev/null 2>&1; then
    echo "错误: 未检测到 foxglove_bridge，8765 端口将无法启动。"
    echo "      请执行: sudo apt install -y ros-humble-foxglove-bridge"
    exit 1
else
    echo "OK: Foxglove Bridge 已准备就绪。"
fi

# 进入项目目录
cd "$WORKSPACE_DIR" || { echo "错误: 无法进入目录 $WORKSPACE_DIR"; exit 1; }

# 2.8 端口占用预检 (3000 后端 / 5173 前端 / 8765 Foxglove)
echo "检查端口占用 (3000/5173/8765)..."
check_port() {
    local port="$1"
    local name="$2"
    local occupied=""
    if command -v ss > /dev/null 2>&1; then
        occupied=$(ss -lntp 2>/dev/null | awk -v p=":${port}$" '$4 ~ p {print}')
    elif command -v lsof > /dev/null 2>&1; then
        occupied=$(lsof -iTCP:"${port}" -sTCP:LISTEN 2>/dev/null)
    fi
    if [ -n "$occupied" ]; then
        echo "错误: 端口 ${port} (${name}) 已被占用，请先释放后再启动。"
        echo "$occupied"
        exit 1
    fi
}
check_port 3000 "后端"
check_port 5173 "前端"
check_port 8765 "Foxglove"

# 3. 检查 node_modules 是否存在
if [ ! -d "node_modules" ]; then
    echo "未检测到 node_modules，正在安装依赖..."
    npm install
fi

# 获取本机 IP (用于显示访问地址)
LOCAL_IP=$(hostname -I | awk '{print $1}')

echo ""
echo "中控台即将运行。"
echo "本机访问地址: http://localhost:5173"
if [ -n "$LOCAL_IP" ]; then
    echo "外部设备访问: http://$LOCAL_IP:5173"
fi
echo "按下 Ctrl+C 可停止运行。"
echo "---------------------------------------------------"

# 4. 启动后端服务 (管理 ROS 2 任务)
if [ -f "server.js" ]; then
    echo "正在启动后端服务 (端口 3000)..."
    node server.js &
    BACKEND_PID=$!

    # 等待后端启动
    sleep 2

    # 触发自动启动任务 (例如 Foxglove)
    echo "正在触发自动启动服务..."
    curl -s -X POST http://localhost:3000/api/run_task/startup > /dev/null

    # 处理退出信号，确保先停止 ROS 任务再关闭后端
    CLEANUP_DONE=false
    cleanup() {
        if [ "$CLEANUP_DONE" = true ]; then return; fi
        CLEANUP_DONE=true

        echo ""
        echo "---------------------------------------------------"
        echo "正在停止机器人中控台服务..."

        # 释放所有由后端启动的 ROS 任务 (静默执行；彻底停止可能耗时，加 --max-time 防止拖死脚本)
        curl -s --max-time 30 -X POST http://localhost:3000/api/stop_task/startup > /dev/null 2>&1
        curl -s --max-time 30 -X POST http://localhost:3000/api/stop_task/mapping > /dev/null 2>&1
        curl -s --max-time 30 -X POST http://localhost:3000/api/stop_task/navigation > /dev/null 2>&1

        # 杀掉后端进程
        if [ -n "$BACKEND_PID" ]; then
            kill $BACKEND_PID 2>/dev/null
        fi

        echo "中控台已退出，未清理外部 ROS 进程。"
        echo "---------------------------------------------------"
    }
    trap cleanup INT TERM EXIT
else
    echo "警告: 未找到 server.js，后端服务未启动。"
fi

# 5. 启动开发服务器 (前端界面)
echo "正在启动前端界面..."
npm run dev
