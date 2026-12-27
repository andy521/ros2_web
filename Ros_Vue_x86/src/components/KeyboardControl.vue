<template>
  <div class="card" v-if="connected">
    <div class="card-header">
      <span>键盘控制</span>
      <button class="kb-toggle" type="button" @click="showSettings = !showSettings">
        {{ showSettings ? '收起' : '设置' }}
      </button>
    </div>
    <div class="card-body">
      <div v-if="showSettings" class="kb-settings">
        <label class="kb-field">
          <span>线速度上限 (m/s)</span>
          <input type="number" min="0.01" max="3" step="0.01" v-model.number="linearInput" />
        </label>
        <label class="kb-field">
          <span>角速度上限 (rad/s)</span>
          <input type="number" min="0.01" max="6" step="0.1" v-model.number="angularInput" />
        </label>
        <button class="btn kb-apply" type="button" @click="applySettings">应用</button>
        <div v-if="settingError" class="kb-error">{{ settingError }}</div>
      </div>

      <div class="kb-info">
        <div>线速度上限：<b>{{ Number(maxLinearSpeed).toFixed(2) }}</b> m/s</div>
        <div>角速度上限：<b>{{ Number(maxAngularSpeed).toFixed(2) }}</b> rad/s</div>
      </div>

      <div class="kb-keys">
        <div class="kb-row"><kbd>W</kbd> 前进</div>
        <div class="kb-row"><kbd>S</kbd> 后退</div>
        <div class="kb-row"><kbd>A</kbd> 左转</div>
        <div class="kb-row"><kbd>D</kbd> 右转</div>
        <div class="kb-note">Q/E 横移：当前差速底盘不支持（已禁用）</div>
      </div>

      <div class="kb-status">
        {{ activeKeys.length ? '按下：' + activeKeys.join(' + ') : '空闲（松开全部按键发送零速）' }}
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, watch, computed, onMounted, onUnmounted } from 'vue'

const props = defineProps({
  connected: { type: Boolean, default: false },
  maxLinearSpeed: { type: Number, default: 0.15 },
  maxAngularSpeed: { type: Number, default: 0.8 }
})

const emit = defineEmits(['velocity', 'speed-settings-change'])

const showSettings = ref(false)
const linearInput = ref(props.maxLinearSpeed)
const angularInput = ref(props.maxAngularSpeed)
const settingError = ref('')

const keys = { w: false, a: false, s: false, d: false }
const activeKeys = computed(() => Object.keys(keys).filter((k) => keys[k]).map((k) => k.toUpperCase()))

let interval = null

watch(() => props.maxLinearSpeed, (v) => { linearInput.value = v })
watch(() => props.maxAngularSpeed, (v) => { angularInput.value = v })

function clamp(v, min, max) { return Math.min(max, Math.max(min, v)) }

function applySettings() {
  let l = Number(linearInput.value)
  let a = Number(angularInput.value)
  if (!Number.isFinite(l) || !Number.isFinite(a)) {
    settingError.value = '请输入有效数字'
    return
  }
  l = clamp(l, 0.01, 3)
  a = clamp(a, 0.01, 6)
  linearInput.value = l
  angularInput.value = a
  settingError.value = ''
  emit('speed-settings-change', { linear: l, angular: a })
}

function update() {
  let linearX = 0
  let angularZ = 0
  if (keys.w) linearX += props.maxLinearSpeed
  if (keys.s) linearX -= props.maxLinearSpeed
  if (keys.a) angularZ += props.maxAngularSpeed
  if (keys.d) angularZ -= props.maxAngularSpeed
  emit('velocity', { linearX, angularZ })
}

function stop(sendZero = true) {
  keys.w = keys.a = keys.s = keys.d = false
  if (interval) { clearInterval(interval); interval = null }
  if (sendZero) emit('velocity', { linearX: 0, angularZ: 0 })
}

function isTypingTarget(t) {
  if (!t) return false
  const tag = t.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || t.isContentEditable
}

function onKeyDown(e) {
  if (!props.connected) return
  if (e.ctrlKey || e.metaKey || e.altKey) return
  if (isTypingTarget(e.target)) return
  const k = e.key.toLowerCase()
  if (!['w', 'a', 's', 'd'].includes(k)) return
  if (!keys[k]) {
    keys[k] = true
    if (!interval) {
      update()
      interval = setInterval(update, 50)
    }
  }
}

function onKeyUp(e) {
  const k = e.key.toLowerCase()
  if (!['w', 'a', 's', 'd'].includes(k)) return
  keys[k] = false
  if (!keys.w && !keys.a && !keys.s && !keys.d) stop(true)
}

function onBlur() { stop(true) }

onMounted(() => {
  window.addEventListener('keydown', onKeyDown)
  window.addEventListener('keyup', onKeyUp)
  window.addEventListener('blur', onBlur)
})

onUnmounted(() => {
  window.removeEventListener('keydown', onKeyDown)
  window.removeEventListener('keyup', onKeyUp)
  window.removeEventListener('blur', onBlur)
  stop(false)
})
</script>

<style scoped>
.card-header { display: flex; justify-content: space-between; align-items: center; }
.kb-toggle {
  background: rgba(99, 102, 241, 0.12);
  border: 1px solid var(--border-color);
  color: var(--text-secondary);
  border-radius: 6px;
  padding: 2px 10px;
  font-size: 0.75rem;
  cursor: pointer;
}
.kb-settings { margin-bottom: 10px; display: flex; flex-direction: column; gap: 8px; }
.kb-field { display: flex; flex-direction: column; gap: 4px; font-size: 0.8rem; color: var(--text-secondary); }
.kb-field input { padding: 6px 8px; border: 1px solid var(--border-color); border-radius: 6px; font-family: var(--font-mono); }
.kb-apply { padding: 8px; font-weight: 600; }
.kb-error { color: #dc2626; font-size: 0.78rem; }
.kb-info { font-size: 0.85rem; color: var(--text-secondary); margin-bottom: 8px; }
.kb-info b { color: var(--text-primary); font-family: var(--font-mono); }
.kb-keys { display: grid; grid-template-columns: 1fr 1fr; gap: 4px 10px; font-size: 0.82rem; color: var(--text-secondary); }
.kb-row kbd {
  display: inline-block;
  min-width: 18px;
  text-align: center;
  padding: 1px 6px;
  border: 1px solid var(--border-color);
  border-radius: 4px;
  background: #f1f5f9;
  font-family: var(--font-mono);
  font-size: 0.78rem;
  color: var(--text-primary);
}
.kb-note { grid-column: 1 / -1; margin-top: 4px; font-size: 0.75rem; color: var(--text-muted); }
.kb-status { margin-top: 8px; font-size: 0.78rem; color: #2563eb; }
</style>