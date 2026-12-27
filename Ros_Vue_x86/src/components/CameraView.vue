<template>
  <div class="card camera-card">
    <div class="card-header">摄像头</div>
    <div class="card-body camera-body">
      <div class="camera-frame" @dblclick="openLightbox">
        <img
          v-if="activeUrl"
          :key="imageKey"
          class="camera-stream"
          :src="displayUrl"
          alt="摄像头画面"
          @load="onLoad"
          @error="onError"
        >
        <div v-if="!streamLoaded" class="camera-placeholder">
          {{ cameraMessage }}
        </div>
        <button v-if="activeUrl" class="camera-expand" type="button" title="放大" @click="openLightbox">⤢</button>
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

    <Teleport to="body">
      <div v-if="lightboxOpen" class="camera-lightbox" @click.self="closeLightbox">
        <button class="lightbox-close" type="button" @click="closeLightbox">✕</button>
        <img :key="'lb-' + imageKey" class="lightbox-img" :src="displayUrl" alt="摄像头放大" @load="onLoad" @error="onError">
      </div>
    </Teleport>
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

const displayUrl = computed(() => {
  if (!activeUrl.value) return ''
  const separator = activeUrl.value.includes('?') ? '&' : '?'
  return `${activeUrl.value}${separator}_=${imageKey.value}`
})

function onLoad() {
  streamLoaded.value = true
  emit('status', { online: true })
}

function onError() {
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
  imageKey.value += 1
}

function onEsc(e) {
  if (e.key === 'Escape') closeLightbox()
}

function openLightbox() {
  if (!activeUrl.value) return
  lightboxOpen.value = true
  imageKey.value += 1
  window.addEventListener('keydown', onEsc)
}

function closeLightbox() {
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
.camera-frame { position: relative; }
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
  background: rgba(0, 0, 0, 0.9);
  display: flex;
  align-items: center;
  justify-content: center;
}
.lightbox-img {
  max-width: 96vw;
  max-height: 92vh;
  object-fit: contain;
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
}
</style>
