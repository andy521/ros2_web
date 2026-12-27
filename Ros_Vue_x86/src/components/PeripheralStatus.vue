<template>
  <div class="card" v-if="connected">
    <div class="card-header">外设状态</div>
    <div class="card-body">
      <div class="per-row">
        <span class="dot" :class="dotClass(cameraOnline)"></span>
        相机：{{ statusText(cameraOnline) }}
      </div>
      <div class="per-row">
        <span class="dot" :class="boardOnline ? 'dot-on' : 'dot-off'"></span>
        主控：{{ boardOnline ? '在线' : '掉线' }}
      </div>
      <div class="per-row">
        <span class="dot dot-na"></span>
        语音：不适用
      </div>
      <div class="per-note">主控在线＝/odom 或 /battery_state 数据新鲜（&lt; {{ Math.round(freshnessMs / 1000) }}s）</div>
    </div>
  </div>
</template>

<script setup>
const props = defineProps({
  connected: { type: Boolean, default: false },
  cameraOnline: { default: null },
  boardOnline: { type: Boolean, default: false },
  freshnessMs: { type: Number, default: 15000 }
})

function statusText(v) {
  return v === null || v === undefined ? '未知' : (v ? '在线' : '掉线')
}
function dotClass(v) {
  return v === null || v === undefined ? 'dot-na' : (v ? 'dot-on' : 'dot-off')
}
</script>

<style scoped>
.per-row {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 0.85rem;
  padding: 3px 0;
  color: var(--text-secondary);
}
.dot { width: 9px; height: 9px; border-radius: 50%; display: inline-block; }
.dot-on { background: #22c55e; }
.dot-off { background: #ef4444; }
.dot-na { background: #94a3b8; }
.per-note { margin-top: 6px; font-size: 0.75rem; color: var(--text-muted); }
</style>