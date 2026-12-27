<template>
  <div class="console-layout">
    <!-- 顶部导航栏 -->
    <header class="console-header">
      <h1>机器人中控台</h1>
      <div class="status-indicator">
        <span class="status-dot" :class="connectionState"></span>
        <span>{{ statusText }}</span>
      </div>
    </header>

    <!-- 全局提示条 -->
    <div v-if="navGoalHint" class="nav-goal-hint">
      <span>{{ navGoalHint }}</span>
      <button type="button" class="nav-goal-hint-close" @click="navGoalHint = ''">✕</button>
    </div>

    <!-- 主体三栏布局 -->
    <main class="console-body">
      <!-- 左栏: 摇杆 + 摄像头 + 键盘 -->
      <section class="left-panel">
        <JoystickControl
          :connected="isConnected"
          @velocity-change="onVelocityChange"
        />

        <CameraView
          :default-url="cameraStreamUrl"
          @status="onCameraStatus"
        />

        <KeyboardControl
          :connected="isConnected"
          :max-linear-speed="maxLinearVelocity"
          :max-angular-speed="maxAngularVelocity"
          @velocity="onKeyboardVelocity"
          @speed-settings-change="onSpeedSettings"
        />
      </section>

      <!-- 中栏: 地图 -->
      <section class="center-panel">
        <SlamMap
          ref="slamMapRef"
          :connected="isConnected"
          :mapData="mapData"
          :costmapData="costmapData"
          :scanData="scanData"
          :tfData="tfData"
          :planData="planData"
          :layers="mapLayers"
          :isMapping="mappingActive"
          :isNavigating="navigationActive"
          v-model:isSettingPose="isSettingPose"
          :multiPointMode="multiPointMode"
          :waypoints="waypointQueue"
          :activeWaypoint="activeWaypoint"
          :navFeedback="navFeedback"
          @goal-set="onGoalSet"
          @goal-rejected="onGoalRejected"
          @waypoint-add="onWaypointAdd"
          @waypoint-reached="onWaypointReached"
          @initial-pose-set="onInitialPoseSet"
        />
      </section>

      <!-- 右栏: 连接 + 电量 + 资源 + 外设 + 建图/导航 + 图层 -->
      <section class="right-panel">
        <ConnectionPanel
          :connectionState="connectionState"
          :errorMessage="errorMessage"
          @connect="handleConnect"
          @disconnect="handleDisconnect"
        />

        <BatteryStatus
          :percentage="batteryPercentage"
          :voltage="batteryVoltage"
          :connected="isConnected"
        />

        <TelemetryPanel
          v-if="isConnected"
          :odomData="odomData"
        />

        <SystemResources v-if="isConnected" :connected="isConnected" />

        <PeripheralStatus
          v-if="isConnected"
          :connected="isConnected"
          :camera-online="cameraOnline"
          :board-online="boardOnline"
        />

        <MappingControl 
          :connected="isConnected" 
          v-model:isMapping="mappingActive"
          @mappingStarted="onMappingStarted"
        />

        <NavigationControl
          :connected="isConnected"
          v-model:isNavigating="navigationActive"
          v-model:isSettingPose="isSettingPose"
          v-model:multiPointMode="multiPointMode"
          :waypointCount="waypointQueue.length + (activeWaypoint ? 1 : 0)"
          @clear-waypoints="clearWaypoints"
        />

        <div class="card" v-if="isConnected">
          <div class="card-header">
            图层控制
          </div>
          <div class="card-body">
            <div class="layer-controls">
              <div class="layer-item">
                <span>显示地图</span>
                <label class="switch">
                  <input type="checkbox" v-model="mapLayers.map">
                  <span class="slider"></span>
                </label>
              </div>
              <div class="layer-item">
                <span>显示代价地图</span>
                <label class="switch">
                  <input type="checkbox" v-model="mapLayers.costmap">
                  <span class="slider"></span>
                </label>
              </div>
              <div class="layer-item">
                <span>显示激光</span>
                <label class="switch">
                  <input type="checkbox" v-model="mapLayers.scan">
                  <span class="slider"></span>
                </label>
              </div>
              <div class="layer-item">
                <span>显示机器人</span>
                <label class="switch">
                  <input type="checkbox" v-model="mapLayers.robot">
                  <span class="slider"></span>
                </label>
              </div>
              <div class="layer-item">
                <span>显示路径</span>
                <label class="switch">
                  <input type="checkbox" v-model="mapLayers.path">
                  <span class="slider"></span>
                </label>
              </div>
              <div class="layer-item">
                <span>显示目标点</span>
                <label class="switch">
                  <input type="checkbox" v-model="mapLayers.goal">
                  <span class="slider"></span>
                </label>
              </div>
            </div>
          </div>
        </div>
      </section>
    </main>
  </div>
</template>

<script setup>
import { ref, computed, watch, onMounted, onUnmounted } from 'vue'
import { useFoxglove } from './composables/useFoxglove.js'
import JoystickControl from './components/JoystickControl.vue'
import KeyboardControl from './components/KeyboardControl.vue'
import BatteryStatus from './components/BatteryStatus.vue'
import SlamMap from './components/SlamMap.vue'
import ConnectionPanel from './components/ConnectionPanel.vue'
import TelemetryPanel from './components/TelemetryPanel.vue'
import MappingControl from './components/MappingControl.vue'
import NavigationControl from './components/NavigationControl.vue'
import CameraView from './components/CameraView.vue'
import SystemResources from './components/SystemResources.vue'
import PeripheralStatus from './components/PeripheralStatus.vue'

const foxglove = useFoxglove()
const slamMapRef = ref(null)
const API_BASE = `http://${window.location.hostname}:3000/api`
const DEFAULT_WS_URL = `ws://${window.location.hostname}:8765`
let connectRetryTimer = null
let nowTimer = null

const TOPIC_DEFAULTS = {
  cmd_vel: '/cmd_vel',
  battery: '/battery',
  map: '/map',
  costmap: '/global_costmap/costmap',
  scan: '/scan',
  tf: '/tf',
  odom: '/odom',
  plan: '/plan',
  goal_pose: '/goal_pose',
  initial_pose: '/initialpose',
  navigate_feedback: '/navigate_to_pose/_action/feedback',
  imu: '/imu'
}

// ---- 运动速度上限（键盘/摇杆共用上限，持久化） ----
const SPEED_STORAGE_KEY = 'ros2-web-x86-motion-speeds'
function clampNum(v, min, max) { return Math.min(max, Math.max(min, Number(v))) }
function loadSpeeds() {
  let linear = 0.15
  let angular = 0.8
  try {
    const raw = localStorage.getItem(SPEED_STORAGE_KEY)
    if (raw) {
      const p = JSON.parse(raw)
      if (Number.isFinite(Number(p.linear))) linear = clampNum(p.linear, 0.01, 3)
      if (Number.isFinite(Number(p.angular))) angular = clampNum(p.angular, 0.01, 6)
    }
  } catch (e) { /* ignore */ }
  return { linear, angular }
}
const initialSpeeds = loadSpeeds()
const maxLinearVelocity = ref(initialSpeeds.linear)
const maxAngularVelocity = ref(initialSpeeds.angular)

// ---- 建图状态 (跨组件共享) ----
const mappingActive = ref(false)

// ---- 导航状态 ----
const navigationActive = ref(false)
const isSettingPose = ref(false)
const multiPointMode = ref(false)
const waypointQueue = ref([])
const activeWaypoint = ref(null)
const waypointAdvancing = ref(false)
const FEEDBACK_REACHED_THRESHOLD = 0.10

// ---- 全局提示 ----
const navGoalHint = ref('')
let navGoalHintTimer = null
function showNavHint(msg, ms = 4000) {
  navGoalHint.value = msg
  if (navGoalHintTimer) clearTimeout(navGoalHintTimer)
  if (ms > 0) navGoalHintTimer = setTimeout(() => { navGoalHint.value = '' }, ms)
}

// ---- 状态 ----
const topics = ref([])
const batteryPercentage = ref(-1)
const batteryVoltage = ref(0)
const mapData = ref(null)
const costmapData = ref(null)
const scanData = ref(null)
const tfData = ref(null)
const odomData = ref(null)
const planData = ref(null)

// 导航反馈数据
const navFeedback = ref(null)
const imuData = ref(null)
const runtimeTopics = ref({ ...TOPIC_DEFAULTS })
// 摄像头地址由后端 /api/runtime_config 的 camera.stream_url 提供，避免先探测错误的旧端口
const cameraStreamUrl = ref('')

// ---- 外设在线状态 ----
const lastOdomAt = ref(0)
const lastBatteryAt = ref(0)
const nowTick = ref(Date.now())
const cameraOnline = ref(null)

// ---- 图层控制 ----
const mapLayers = ref({
  map: true,
  costmap: true,
  scan: true,
  robot: true,
  path: true,
  goal: true
})

// ================= Foxglove 频道 ID ==================
let cmdVelChannelId = null
let goalPoseChannelId = null
let initialPoseChannelId = null

// 订阅 ID
let batterySubId = null
let mapSubId = null
let costmapSubId = null
let scanSubId = null
let tfSubId = null
let odomSubId = null
let planSubId = null
let feedbackSubId = null
let imuSubId = null

// ---- 计算属性 ----
const connectionState = computed(() => foxglove.connectionState.value)
const errorMessage = computed(() => foxglove.errorMessage.value)
const isConnected = computed(() => connectionState.value === 'connected')

const boardOnline = computed(() => {
  const now = nowTick.value
  return (now - lastOdomAt.value < 15000) || (now - lastBatteryAt.value < 15000)
})

const statusText = computed(() => {
  switch (connectionState.value) {
    case 'connected': return '已连接'
    case 'connecting': return '连接中...'
    case 'error': return '连接错误'
    default: return '未连接'
  }
})

// ---- 事件处理 ----
function handleConnect(url = DEFAULT_WS_URL) {
  if (connectionState.value === 'connected' || connectionState.value === 'connecting') return
  foxglove.connect(url)
}

function onMappingStarted() {
  slamMapRef.value?.resetView()
}

function clearAllData() {
  batteryPercentage.value = -1
  batteryVoltage.value = 0
  mapData.value = null
  costmapData.value = null
  scanData.value = null
  tfData.value = null
  odomData.value = null
  planData.value = null
  navFeedback.value = null
  imuData.value = null
  waypointQueue.value = []
  activeWaypoint.value = null
  topics.value = []
}

function resetChannelHandles() {
  cmdVelChannelId = null
  goalPoseChannelId = null
  initialPoseChannelId = null
  batterySubId = null
  mapSubId = null
  costmapSubId = null
  scanSubId = null
  tfSubId = null
  odomSubId = null
  planSubId = null
  feedbackSubId = null
  imuSubId = null
  clearAllData()
}

function handleDisconnect() {
  foxglove.disconnect()
  resetChannelHandles()
}

async function loadRuntimeConfig() {
  try {
    const res = await fetch(`${API_BASE}/runtime_config`)
    const data = await res.json()
    runtimeTopics.value = { ...TOPIC_DEFAULTS, ...(data.topics || {}) }
    cameraStreamUrl.value = data.camera?.stream_url || cameraStreamUrl.value
  } catch (err) {
    console.warn('加载运行时配置失败，使用默认话题:', err)
    runtimeTopics.value = { ...TOPIC_DEFAULTS }
  }
}

function onChannelsReady(event) {
  const channels = event.detail
  topics.value = channels

  if (!cmdVelChannelId) {
    cmdVelChannelId = foxglove.clientAdvertise(runtimeTopics.value.cmd_vel, 'geometry_msgs/Twist', 'json')
  }

  if (!batterySubId) {
    batterySubId = foxglove.subscribe(runtimeTopics.value.battery, (data) => {
      lastBatteryAt.value = Date.now()
      if (data && data.percentage !== undefined) {
        const p = Number(data.percentage)
        if (Number.isFinite(p) && p >= 0) {
          batteryPercentage.value = Math.max(0, Math.min(100, Math.round(p * 100)))
        }
        const v = Number(data.voltage)
        if (Number.isFinite(v)) {
          batteryVoltage.value = v.toFixed(1)
        }
        return
      }
      if (data.data !== undefined) {
        batteryVoltage.value = (data.data / 10).toFixed(1)
        const raw = data.data
        if (raw > 90) {
          batteryPercentage.value = Math.max(0, Math.min(100, Math.round((raw - 96) / (126 - 96) * 100)))
        } else {
          batteryPercentage.value = Math.max(0, Math.min(100, Math.round((raw - 64) / (84 - 64) * 100)))
        }
      }
    })
  }

  if (!mapSubId) {
    mapSubId = foxglove.subscribe(runtimeTopics.value.map, (data) => {
      mapData.value = data
    })
  }

  if (!costmapSubId) {
    costmapSubId = foxglove.subscribe(runtimeTopics.value.costmap, (data) => {
      costmapData.value = data
    })
  }

  if (!scanSubId) {
    scanSubId = foxglove.subscribe(runtimeTopics.value.scan, (data) => {
      scanData.value = data
    })
  }

  if (!tfSubId) {
    tfSubId = foxglove.subscribe(runtimeTopics.value.tf, (data) => {
      tfData.value = data
    })
  }

  if (!odomSubId) {
    odomSubId = foxglove.subscribe(runtimeTopics.value.odom, (data) => {
      odomData.value = data
      lastOdomAt.value = Date.now()
    })
  }

  // /goal_pose 发布频道保留（回退用，不作主通道）
  if (!goalPoseChannelId) {
    goalPoseChannelId = foxglove.clientAdvertise(runtimeTopics.value.goal_pose, 'geometry_msgs/PoseStamped', 'json')
  }

  if (!planSubId) {
    planSubId = foxglove.subscribe(runtimeTopics.value.plan, (data) => {
      planData.value = data
    })
  }

  if (!initialPoseChannelId) {
    initialPoseChannelId = foxglove.clientAdvertise(runtimeTopics.value.initial_pose, 'geometry_msgs/PoseWithCovarianceStamped', 'json')
  }

  if (!feedbackSubId) {
    feedbackSubId = foxglove.subscribe(runtimeTopics.value.navigate_feedback, (data) => {
      navFeedback.value = normalizeNavFeedback(data)
    })
  }

  if (!imuSubId) {
    imuSubId = foxglove.subscribe(runtimeTopics.value.imu, (data) => {
      imuData.value = data
    })
  }
}

function normalizeNavFeedback(data) {
  if (!data || typeof data !== 'object') return null

  if (typeof data.distance_remaining === 'number' || data.estimated_time_remaining) {
    const eta = data.estimated_time_remaining || {}
    return {
      distance_remaining: Number.isFinite(data.distance_remaining) ? data.distance_remaining : null,
      estimated_time_remaining: {
        sec: Number.isFinite(eta.sec) ? eta.sec : 0,
        nanosec: Number.isFinite(eta.nanosec) ? eta.nanosec : (Number.isFinite(eta.nsec) ? eta.nsec : 0)
      }
    }
  }

  if (data.feedback && typeof data.feedback === 'object') {
    const eta = data.feedback.estimated_time_remaining || {}
    return {
      distance_remaining: Number.isFinite(data.feedback.distance_remaining) ? data.feedback.distance_remaining : null,
      estimated_time_remaining: {
        sec: Number.isFinite(eta.sec) ? eta.sec : 0,
        nanosec: Number.isFinite(eta.nanosec) ? eta.nanosec : (Number.isFinite(eta.nsec) ? eta.nsec : 0)
      }
    }
  }

  return null
}

window.addEventListener('foxglove:channels', onChannelsReady)
window.addEventListener('foxglove:channels_update', onChannelsReady)
onUnmounted(() => {
  window.removeEventListener('foxglove:channels', onChannelsReady)
  window.removeEventListener('foxglove:channels_update', onChannelsReady)
  handleDisconnect()
})

watch(connectionState, (state) => {
  if (state !== 'connected') resetChannelHandles()
})

// ---- 前置校验（连接 → 导航已启动） ----
function checkNavPrerequisites() {
  if (!isConnected.value) return { ok: false, reason: '请先连接机器人' }
  if (!navigationActive.value) return { ok: false, reason: '请先点击“开始导航”（并选择地图）' }
  return { ok: true }
}

// ---- 通过后端 action 下发导航目标 ----
async function postNavigateGoal(x, y, yaw = 0) {
  try {
    const res = await fetch(`${API_BASE}/navigate_to_pose`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ x, y, yaw })
    })
    const data = await res.json().catch(() => ({}))
    if (res.ok && data.success) {
      return true
    }
    showNavHint(data.error || `导航目标下发失败(${res.status})`)
    return false
  } catch (err) {
    showNavHint('无法连接本地控制服务')
    return false
  }
}

// ---- 摇杆速度变化 → 发送 Twist（导航中拦截，保持 /cmd_vel 单一主人） ----
function onVelocityChange({ linearX, angularZ }) {
  if (navigationActive.value) { showNavHint('导航中请勿手动控车', 2500); return }
  if (cmdVelChannelId && isConnected.value) {
    foxglove.sendTwist(cmdVelChannelId, linearX, angularZ)
  }
}

// ---- 键盘卡片速度事件 → 统一单一发送出口（导航中拦截） ----
function onKeyboardVelocity({ linearX, angularZ }) {
  if (navigationActive.value) { showNavHint('导航中请勿手动控车', 2500); return }
  if (cmdVelChannelId && isConnected.value) {
    foxglove.sendTwist(cmdVelChannelId, linearX, angularZ)
  }
}

// ---- 速度上限变更 → 更新并持久化 ----
function onSpeedSettings({ linear, angular }) {
  maxLinearVelocity.value = clampNum(linear, 0.01, 3)
  maxAngularVelocity.value = clampNum(angular, 0.01, 6)
  try {
    localStorage.setItem(SPEED_STORAGE_KEY, JSON.stringify({
      linear: maxLinearVelocity.value,
      angular: maxAngularVelocity.value
    }))
  } catch (e) { /* ignore */ }
}

// ---- 摄像头状态 ----
function onCameraStatus({ online }) {
  cameraOnline.value = !!online
}

// ---- 双击地图设定导航目标（改为后端 action 下发） ----
async function onGoalSet({ x, y }) {
  if (multiPointMode.value) return
  const pre = checkNavPrerequisites()
  if (!pre.ok) { showNavHint(pre.reason); return }
  await postNavigateGoal(x, y, 0)
}

// ---- 未就绪双击的分级提示 ----
function onGoalRejected({ reason } = {}) {
  if (reason === 'setting_pose') {
    showNavHint('正在设置初始位置，请先完成再设目标')
  } else if (!isConnected.value) {
    showNavHint('请先连接机器人')
  } else if (!navigationActive.value) {
    showNavHint('请先点击“开始导航”（并选择地图），再双击设定目标')
  } else {
    showNavHint('当前无法设定导航目标')
  }
}

// ---- 多点导航：逐点通过后端 action 下发 ----
async function sendGoalPose(x, y) {
  const pre = checkNavPrerequisites()
  if (!pre.ok) { showNavHint(pre.reason); return false }
  return postNavigateGoal(x, y, 0)
}

function dispatchNextWaypoint() {
  if (!multiPointMode.value) return
  if (waypointQueue.value.length === 0) {
    activeWaypoint.value = null
    return
  }
  const next = waypointQueue.value.shift()
  activeWaypoint.value = next
  sendGoalPose(next.x, next.y)
}

function advanceWaypoint() {
  if (!multiPointMode.value || !activeWaypoint.value) return
  if (waypointAdvancing.value) return
  waypointAdvancing.value = true
  setTimeout(() => {
    dispatchNextWaypoint()
    waypointAdvancing.value = false
  }, 200)
}

function onWaypointAdd({ x, y }) {
  if (!multiPointMode.value) return
  waypointQueue.value.push({ x, y })
  if (!activeWaypoint.value) {
    dispatchNextWaypoint()
  }
}

function clearWaypoints() {
  waypointQueue.value = []
  activeWaypoint.value = null
  waypointAdvancing.value = false
  // 清空全部航点/退出多点/停止导航时同步清除规划路径展示
  planData.value = null
  slamMapRef.value?.clearGoal()
}

function onWaypointReached() {
  advanceWaypoint()
}

// ---- 初始位置设定 ----
function onInitialPoseSet({ x, y, yaw }) {
  if (initialPoseChannelId && isConnected.value) {
    foxglove.sendInitialPose(initialPoseChannelId, x, y, yaw)
  }
  isSettingPose.value = false
}

watch(multiPointMode, (enabled) => {
  if (!enabled) clearWaypoints()
})

watch(navigationActive, (running) => {
  if (running) {
    slamMapRef.value?.resetView()
  } else {
    clearWaypoints()
  }
})

watch(() => navFeedback.value?.distance_remaining, (distance) => {
  if (!multiPointMode.value || !activeWaypoint.value) return
  if (typeof distance !== 'number' || !Number.isFinite(distance)) return
  if (distance <= FEEDBACK_REACHED_THRESHOLD) {
    advanceWaypoint()
  }
})

onMounted(() => {
  loadRuntimeConfig()
  handleConnect()
  connectRetryTimer = setInterval(() => {
    if (connectionState.value !== 'connected') {
      handleConnect()
    }
  }, 5000)
  nowTimer = setInterval(() => { nowTick.value = Date.now() }, 1000)
})

onUnmounted(() => {
  if (connectRetryTimer) {
    clearInterval(connectRetryTimer)
    connectRetryTimer = null
  }
  if (nowTimer) {
    clearInterval(nowTimer)
    nowTimer = null
  }
  if (navGoalHintTimer) clearTimeout(navGoalHintTimer)
})
</script>

<style scoped>
.nav-goal-hint {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin: 6px 12px 0;
  padding: 8px 14px;
  border-radius: 8px;
  background: rgba(37, 99, 235, 0.12);
  border: 1px solid rgba(37, 99, 235, 0.35);
  color: #1d4ed8;
  font-size: 0.85rem;
}
.nav-goal-hint-close {
  border: none;
  background: transparent;
  color: #1d4ed8;
  cursor: pointer;
  font-size: 0.9rem;
}
</style>
