<template>
  <div class="card camera-card">
    <div class="card-header">摄像头</div>
    <div class="card-body camera-body">
      <div
        class="camera-frame"
        :class="{ 'camera-lightbox': lightboxOpen }"
        @dblclick="openLightbox"
        @click.self="closeLightbox"
      >
        <!-- 单源 MJPEG：灯箱只切换样式，不重建 <img>，避免抢占相机的单客户端连接 -->
        <img
          v-if="activeUrl"
          :key="imageKey"
          ref="streamImg"
          class="camera-stream"
          :class="{ 'lightbox-img': lightboxOpen }"
          :src="displayUrl"
          alt="摄像头画面"
          @load="onLoad"
          @error="onError"
        >
        <div
          v-if="!activeUrl || !streamLoaded"
          class="camera-placeholder"
          :class="{ 'lightbox-placeholder': lightboxOpen }"
        >
          {{ activeUrl ? cameraMessage : '未配置摄像头地址' }}
        </div>
        <button
          v-if="activeUrl && !lightboxOpen"
          class="camera-expand"
          type="button"
          title="放大"
          @click.stop="openLightbox"
        >⤢</button>
        <button
          v-if="lightboxOpen"
          class="lightbox-close"
          type="button"
          title="关闭"
          @click.stop="closeLightbox"
        >✕</button>
      </div>

      <div class="camera-controls">
        <input
          v-model.trim="draftUrl"
          class="url-input camera-url-input"
          type="text"
          placeholder="http://摄像头地址"
          @keyup.enter="applyUrl"
        >
        <button class="btn camera-btn" type="button" @click="applyUrl">应用</button>
        <button class="btn camera-btn camera-btn-secondary" type="button" @click="reloadStream">刷新</button>
      </div>
    </div>
  </div>
</template>

<script setup>
import { computed, ref, watch, onUnmounted } from 'vue'

const props = defineProps({
  defaultUrl: { type: String, default: '' }
})

const emit = defineEmits(['status'])

const draftUrl = ref(props.defaultUrl)
const activeUrl = ref(props.defaultUrl)
const imageKey = ref(0)
const streamLoaded = ref(false)
const cameraMessage = ref('等待摄像头画面...')
const lightboxOpen = ref(false)
const streamImg = ref(null)

const displayUrl = computed(() => {
  if (!activeUrl.value) return ''
  const separator = activeUrl.value.includes('?') ? '&' : '?'
  return `${activeUrl.value}${separator}_=${imageKey.value}`
})

// 忽略已卸载旧 <img> 迟到的 load/error 事件，避免旧地址结果覆盖当前状态
function isCurrentImg(event) {
  return !event || !streamImg.value || event.target === streamImg.value
}

function onLoad(event) {
  if (!isCurrentImg(event)) return
  streamLoaded.value = true
  cameraMessage.value = '等待摄像头画面...'
  emit('status', { online: true })
}

function onError(event) {
  if (!isCurrentImg(event)) return
  streamLoaded.value = false
  cameraMessage.value = '相机掉线/异常'
  emit('status', { online: false })
}

function applyUrl() {
  activeUrl.value = draftUrl.value
  streamLoaded.value = false
  cameraMessage.value = '等待摄像头画面...'
  imageKey.value += 1
  emit('status', { online: false })
}

function reloadStream() {
  streamLoaded.value = false
  cameraMessage.value = '等待摄像头画面...'
  imageKey.value += 1
}

function onEsc(e) {
  if (e.key === 'Escape') closeLightbox()
}

function openLightbox() {
  if (!activeUrl.value || lightboxOpen.value) return
  lightboxOpen.value = true
  window.addEventListener('keydown', onEsc)
}

function closeLightbox() {
  if (!lightboxOpen.value) return
  lightboxOpen.value = false
  window.removeEventListener('keydown', onEsc)
}

watch(() => props.defaultUrl, (url) => {
  if (!url || activeUrl.value === url) return
  draftUrl.value = url
  activeUrl.value = url
  streamLoaded.value = false
  cameraMessage.value = '等待摄像头画面...'
  imageKey.value += 1
})

onUnmounted(() => {
  window.removeEventListener('keydown', onEsc)
})
</script>

<style scoped>
.camera-frame {
  cursor: zoom-in;
}
.camera-expand {
  position: absolute;
  top: 6px;
  right: 6px;
  width: 28px;
  height: 28px;
  border-radius: 6px;
  border: 1px solid rgba(255, 255, 255, 0.5);
  background: rgba(15, 23, 42, 0.55);
  color: #fff;
  cursor: pointer;
  font-size: 1rem;
  line-height: 1;
}
.camera-lightbox {
  position: fixed;
  inset: 0;
  z-index: 9999;
  width: auto;
  height: auto;
  max-width: none;
  max-height: none;
  aspect-ratio: auto;
  min-height: 0;
  border: none;
  border-radius: 0;
  background: rgba(0, 0, 0, 0.9);
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  cursor: zoom-out;
}
.camera-lightbox .camera-stream,
.lightbox-img {
  position: static;
  inset: auto;
  width: auto;
  height: auto;
  max-width: 96vw;
  max-height: 92vh;
  aspect-ratio: auto;
  object-fit: contain;
  background: transparent;
  border-radius: 0;
}
.lightbox-placeholder {
  color: #e2e8f0;
  font-size: 0.95rem;
}
.lightbox-close {
  position: absolute;
  top: 16px;
  right: 20px;
  width: 40px;
  height: 40px;
  border-radius: 50%;
  border: none;
  background: rgba(255, 255, 255, 0.2);
  color: #fff;
  font-size: 1.2rem;
  cursor: pointer;
  z-index: 1;
}
</style>
