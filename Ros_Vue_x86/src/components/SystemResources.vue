<template>
  <div class="card" v-if="connected">
    <div class="card-header">系统资源</div>
    <div class="card-body">
      <div class="sys-row"><span>CPU 使用率</span><span class="sys-val">{{ cpuText }}</span></div>
      <div class="sys-row"><span>内存</span><span class="sys-val">{{ memText }}</span></div>
      <div class="sys-row"><span>CPU 温度</span><span class="sys-val">{{ tempText }}</span></div>
      <div class="sys-row"><span>设备时钟</span><span class="sys-val">{{ clockText }}</span></div>
      <div class="sys-row"><span>主机</span><span class="sys-val">{{ hostname || '—' }}</span></div>
    </div>
  </div>
</template>

<script setup>
import { ref, computed, onMounted, onUnmounted } from 'vue'

const props = defineProps({ connected: { type: Boolean, default: false } })
const API_BASE = `http://${window.location.hostname}:3000/api`

const data = ref(null)
const hostname = ref('')
const clockOffset = ref(0)
const nowTick = ref(Date.now())

let pollTimer = null
let clockTimer = null

function fmt(v, unit) {
  return (v === null || v === undefined || Number.isNaN(v)) ? '—' : `${v}${unit}`
}

const cpuText = computed(() => fmt(data.value?.cpu_percent, '%'))
const memText = computed(() => {
  const m = data.value?.memory
  if (!m) return '—'
  const gb = (b) => (b / 1073741824).toFixed(1)
  return `${gb(m.used_bytes)} / ${gb(m.total_bytes)} GB (${m.percent}%)`
})
const tempText = computed(() => fmt(data.value?.cpu_temperature_c, ' ℃'))
const clockText = computed(() => new Date(nowTick.value + clockOffset.value).toLocaleTimeString())

async function load() {
  try {
    const ctrl = new AbortController()
    const to = setTimeout(() => ctrl.abort(), 4000)
    const res = await fetch(`${API_BASE}/system-status`, { signal: ctrl.signal })
    clearTimeout(to)
    const d = await res.json()
    data.value = d
    if (d.hostname) hostname.value = d.hostname
    if (typeof d.server_time === 'number') clockOffset.value = d.server_time - Date.now()
  } catch (e) {
    // 保留上一帧数据，避免闪烁
  }
}

onMounted(() => {
  load()
  pollTimer = setInterval(load, 2000)
  clockTimer = setInterval(() => { nowTick.value = Date.now() }, 1000)
})

onUnmounted(() => {
  if (pollTimer) clearInterval(pollTimer)
  if (clockTimer) clearInterval(clockTimer)
})
</script>

<style scoped>
.sys-row {
  display: flex;
  justify-content: space-between;
  font-size: 0.85rem;
  padding: 3px 0;
  color: var(--text-secondary);
}
.sys-val { color: var(--text-primary); font-family: var(--font-mono); }
</style>