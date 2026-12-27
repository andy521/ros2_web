#!/usr/bin/env bash
# =================================================================
# LEAP_ROS 图传版 · 环境自检脚本 (只读)
# -----------------------------------------------------------------
# 本脚本仅执行「查询类」命令，不修改、不创建、不删除任何文件，
# 也不改动任何配置。报告请通过 `bash collect_env.sh | tee report.txt`
# 自行落盘，用于回填实施手册第 2.1 节 14 项信息。
#
# 用法：
#   bash collect_env.sh 2>&1 | tee report.txt
# =================================================================

echo "===== 1. SYSTEM ====="
uname -a
grep -E "^(PRETTY_NAME|VERSION_ID)=" /etc/os-release 2>/dev/null
echo "USER=$(whoami)  HOME=$HOME"

echo "===== 2. ROS ====="
# 尝试加载 humble（只读，仅影响当前子 shell 环境变量）
if [ -f /opt/ros/humble/setup.bash ]; then
    # shellcheck disable=SC1091
    source /opt/ros/humble/setup.bash 2>/dev/null && echo "humble: OK" || echo "humble: FAIL"
else
    echo "humble: setup.bash NOT FOUND"
fi
echo "ROS_DISTRO=${ROS_DISTRO:-<未设置>}"
which ros2 2>/dev/null || echo "ros2: NOT FOUND"
echo "--- 关键软件包 ---"
if command -v dpkg > /dev/null 2>&1; then
    dpkg -l 2>/dev/null | grep -E "ros-humble-(foxglove-bridge|nav2-map-server|compressed-image|slam-gmapping|navigation2)" \
        | awk '{print $2, $3}' || echo "(相关包未装)"
else
    echo "(非 dpkg 系统，跳过)"
fi

echo "===== 3. WORKSPACES ====="
find /home -maxdepth 4 -type d -name "xuegeros_ws" 2>/dev/null | while read -r ws; do
    echo "WS: $ws"
    if [ -f "$ws/install/setup.bash" ]; then
        echo "  install: OK"
    else
        echo "  install: MISSING (需 colcon build)"
    fi
    echo "  pkgs: $(ls "$ws/src" 2>/dev/null | tr '\n' ' ')"
done
echo "(若上方为空: 未在 /home 下 4 层内找到 xuegeros_ws)"

echo "===== 4. WEB CONSOLE ====="
RW=$(find /home -maxdepth 5 -type d -name "Ros_Vue_x86" 2>/dev/null | head -1)
echo "ROOT: ${RW:-NOT FOUND}"
if [ -n "$RW" ]; then
    if [ -d "$RW/node_modules" ]; then echo "node_modules: OK"; else echo "node_modules: MISSING (需 npm install)"; fi
    if [ -f "$RW/dist/index.html" ]; then echo "dist: OK"; else echo "dist: MISSING (需 npm run build)"; fi
    echo "--- ros_config.json 顶层 key ---"
    python3 -c "import json;print(sorted(json.load(open('$RW/ros_config.json')).keys()))" 2>/dev/null \
        || echo "(无法解析 ros_config.json)"
    echo "--- topics ---"
    python3 -c "import json;print(json.dumps(json.load(open('$RW/ros_config.json')).get('topics',{}),indent=2))" 2>/dev/null
    echo "--- tasks ---"
    python3 -c "import json;print(json.dumps(json.load(open('$RW/ros_config.json')).get('tasks',{}),indent=2))" 2>/dev/null
    echo "--- camera ---"
    python3 -c "import json;print(json.dumps(json.load(open('$RW/ros_config.json')).get('camera',{}),indent=2))" 2>/dev/null
fi

echo "===== 5. NODE ====="
node -v 2>/dev/null || echo "node: NOT FOUND (要求 >= 20)"
npm -v 2>/dev/null || echo "npm: NOT FOUND"

echo "===== 6. NETWORK ====="
echo "--- IPv4 地址 ---"
ip -4 addr show 2>/dev/null || ifconfig 2>/dev/null || echo "(无 ip/ifconfig)"
echo "--- 路由 ---"
ip route 2>/dev/null || echo "(无 ip route)"
echo "提示: 虚拟机网络模式请在 VMware/VirtualBox 设置中确认为「桥接」，本脚本无法读取该信息。"

echo "===== 7. ROS GRAPH ====="
echo "--- ros2 topic list (timeout 10s) ---"
timeout 10 ros2 topic list 2>/dev/null || echo "(ros2 daemon 未起或超时)"
echo "--- 电池相关话题 ---"
timeout 10 ros2 topic list 2>/dev/null | grep -i battery || echo "(未发现 battery 话题)"
echo "--- ros2 node list (timeout 10s) ---"
timeout 10 ros2 node list 2>/dev/null || echo "(ros2 daemon 未起或超时)"

echo "===== 8. DOCKER ====="
docker --version 2>/dev/null || echo "docker: NOT FOUND"
docker ps 2>/dev/null || echo "(docker 未运行或无权限)"

echo "===== 需要人工补充（脚本无法自动获取）====="
echo "第 5 项 虚拟机网络模式 : 【待填】NAT/桥接/仅主机 (必须桥接)"
echo "第 6 项 虚拟机 IP        : 见上『6. NETWORK』IPv4"
echo "第 7 项 小车 IP          : 【待填】小车 Web 后台首页"
echo "第 8 项 通信模式         : 【待填】必须 micro_ros (UDP 8888)"
echo "第 9 项 摄像头 IP        : 【待填】摄像头配置页地址栏"
echo "第 10 项 是否已建图      : 【待填】ls <ws>/src/xuegecar_navigation2/maps/"
echo "===== END ====="