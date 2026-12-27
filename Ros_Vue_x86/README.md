# 机器人中控台 (Robot Control Console)

基于 Web 的 ROS 2 机器人中控台，用于实时监控与控制 LEAP_ROS 图传版机器人。集成地图展示、摇杆控制、电池/里程计监测、建图与导航管理、图传画面显示等功能，前端通过 Foxglove WebSocket 与 ROS 2 通信。

## 核心功能

- 实时 SLAM 栅格地图 / 代价地图 / 激光 / TF 显示
- 摇杆 + WASD 键盘远程控制（`/cmd_vel`）
- 电池状态、里程计实时监测
- 一键建图（Gmapping）/ 停止建图 / 网页端保存地图
- 一键导航（Nav2）/ 点击目标点自主移动
- 摄像头 MJPEG 图传画面显示
- 页面自动连接 Foxglove WebSocket，连接成功显示「已连接」

## 环境要求

| 依赖 | 要求 |
|---|---|
| 操作系统 | Ubuntu 22.04 x86_64（WSL 兼容） |
| ROS | ROS 2 Humble |
| Node.js | **>= 20**（至少 18+，推荐 20 及以上） |
| 数据桥接 | `ros-humble-foxglove-bridge`（`ros2 pkg list | grep foxglove_bridge` 可定位） |
| 其他 | `python3`（配置校验、地图脚本） |

## 端口占用

| 端口 | 用途 | 说明 |
|---|---|---|
| 3000 | 后端 API | `server.js`（Express），管理 ROS 2 任务起停 |
| 5173 | 前端界面 | `npm run dev`（Vite，`--host 0.0.0.0`） |
| 8765 | Foxglove Bridge | WebSocket 数据桥接 |

## 快速启动

```bash
bash start_console.sh
```

启动成功后浏览器访问：`http://localhost:5173`（外部设备：`http://<本机IP>:5173`）。

启动脚本 `start_console.sh` 的执行顺序：

1. 检查 Node.js 环境（缺失则退出）
2. 加载 ROS 2 环境与本地工作空间（`install/setup.bash` 缺失则 **fail-fast 退出**，需先 `colcon build`）
3. 检测 `foxglove_bridge`（未安装则 **fail-fast 退出**，提示安装命令）
4. 端口预检 3000 / 5173 / 8765（被占用则报错退出）
5. 启动后端 `server.js`，并触发 `tasks.startup`（Foxglove Bridge）
6. 以 `npm run dev` 启动前端开发服务器（监听 `0.0.0.0:5173`）

> 注意：后端与任务起停依赖 ROS 环境；若使用 Docker 运行 micro-ROS Agent，请先确保容器已启动。

## 部署配置（重要）

运行配置以项目根目录 `ros_config.json` 为准；若与本文不一致，以 `ros_config.json` 为准。

### 1. `ros_config.json` 关键项

- **`topics.battery`**：当前为 `/battery_state`（前端同时兼容 `sensor_msgs/BatteryState` 与 `std_msgs/UInt16`）。
- **`camera.stream_url`**：图传地址 `http://192.168.3.72:81/`（摄像头 IP `192.168.3.72`，端口 81）；`camera.type` 为 `mjpeg`。
- **`tasks.mapping`**：建图命令 `ros2 launch slam_gmapping slam_gmapping.launch.py`（标识 `gmapping_2d`）。
- **`tasks.navigation`**：导航命令 `ros2 launch xuegecar_navigation2 navigation2.launch.py`。
- **`save_map.save_dir` / `maps_dir`**：地图保存与读取目录，须指向**同一个**真实绝对路径。
  - 已回填为目标环境实际路径：`/home/chuyun/xuegeros_ws/src/xuegecar_navigation2/maps`（用户名 `chuyun`）。
- **`tasks.startup`**：当前仅含 `foxglove` 一项（方案 A：Agent/bringup 人工启动）。若采用方案 B（一键启动），可在此追加 `micro_ros_agent` 与 `bringup` 任务项。

### 2. `server.js` 工作空间自动探测顺序

后端启动 ROS 命令时会依次尝试加载：

1. `ROBOT_WORKSPACE_SETUP`
2. `$ROBOT_WORKSPACE/install/setup.bash`
3. `$HOME/xuegeros_ws/install/setup.bash`
4. `$HOME/xuegecar_ws/install/setup.bash`
5. `$HOME/fishbot/install/setup.bash`

### 3. `start_console.sh`

- 可用环境变量 `ROBOT_WORKSPACE` 指定 ROS 2 工作空间绝对路径。

### 4. `src/App.vue`（可选）

若网页控制端与机器人不在同一台机器：将 `DEFAULT_WS_URL` 中的 `window.location.hostname` 改为机器人实际 IP。

## 配置说明

- `startup`：后台自动运行任务（Foxglove Bridge 高带宽模式）。
- `mapping`：建图算法与参数。
- `navigation`：导航启动命令与参数。
- `save_map`：地图保存命令与路径。
- `camera`：图传地址与类型。
- `topics`：前端订阅/发布的 ROS 2 话题名（不同机器人可直接改这里）。

`topics` 典型字段：`cmd_vel`、`battery`、`map`、`costmap`、`scan`、`tf`、`odom`、`plan`、`goal_pose`、`initial_pose`、`navigate_feedback`、`imu`（共 12 项）。

## 地图保存

通过网页端保存的地图（`.yaml` + `.pgm`）存储在 `save_map.save_dir` / `maps_dir` 指向的目录：`/home/chuyun/xuegeros_ws/src/xuegecar_navigation2/maps`。

## 环境自检

部署后先运行只读自检脚本：

```bash
bash collect_env.sh 2>&1 | tee report.txt
```

据 `report.txt` 回填实施手册第 2.1 节 14 项环境信息。

## 技术栈

- 前端：Vue 3 + Vite
- 后端：Node.js (Express)
- 协议：Foxglove WebSocket v1
- 机器人系统：ROS 2 Humble

## 相关文档

- 实施手册：`docs/LEAP_ROS_图传版_中控台实施手册.md`
- 落地实施规格/设计/任务：`.codeartsdoer/specs/leap_console_deploy/`
- 验证记录模板 / 巡逻整合约定 / 依赖与风险清单：同目录下
