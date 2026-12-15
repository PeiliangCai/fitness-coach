<script setup lang="ts">
import { App as NativeApp } from '@capacitor/app'
import { Capacitor, type PluginListenerHandle } from '@capacitor/core'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import motionSource from '../../assets/training/training-ink.mp4?url'
import { brandLaunchFinishedEvent } from '../../launch/start'

const motionType = 'video/mp4; codecs="avc1.640020"'
const props = defineProps<{ active: boolean }>()
const artwork = ref<HTMLDivElement>()
const video = ref<HTMLVideoElement>()
const inViewport = ref(false)
const pageVisible = ref(false)
const appActive = ref(true)
const reduceMotion = ref(true)
const launchFinished = ref(false)
const requested = ref(false)
const playing = ref(false)
const failed = ref(false)
const shouldPlay = computed(() => launchFinished.value && props.active && inViewport.value && pageVisible.value && appActive.value
  && !reduceMotion.value && !failed.value)
const showVideo = computed(() => requested.value && !reduceMotion.value && !failed.value)

let observer: IntersectionObserver | undefined
let preference: MediaQueryList | undefined
let nativeListener: Promise<PluginListenerHandle | undefined> | undefined

function updateVisibility() {
  pageVisible.value = document.visibilityState === 'visible'
}

function onPageHide() {
  pageVisible.value = false
}

function updatePreference() {
  reduceMotion.value = preference?.matches ?? true
}

function finishLaunch() {
  launchFinished.value = true
}

function revealFrame() {
  if (!shouldPlay.value) {
    video.value?.pause()
    return
  }
  playing.value = true
}

watch([shouldPlay, video], ([active, player], _prior, cleanup) => {
  if (!active) {
    player?.pause()
    playing.value = false
    return
  }
  if (!player) {
    requested.value = true
    return
  }
  let cancelled = false
  cleanup(() => { cancelled = true })
  player.muted = true
  void player.play().catch(() => {
    if (!cancelled) failed.value = true
  })
}, { flush: 'sync' })

onMounted(() => {
  if (!artwork.value || typeof IntersectionObserver !== 'function') return
  if (!document.createElement('video').canPlayType(motionType)) return
  if (document.getElementById('brand-launch')) {
    window.addEventListener(brandLaunchFinishedEvent, finishLaunch, { once: true })
  } else {
    finishLaunch()
  }
  preference = window.matchMedia('(prefers-reduced-motion: reduce)')
  updatePreference()
  updateVisibility()
  preference.addEventListener('change', updatePreference)
  document.addEventListener('visibilitychange', updateVisibility)
  window.addEventListener('pagehide', onPageHide)
  window.addEventListener('pageshow', updateVisibility)

  // Keep the original still visible during startup and wait until the artwork
  // is on screen to create a decoder or request the bundled video.
  observer = new IntersectionObserver(([entry]) => {
    inViewport.value = entry.isIntersecting && entry.intersectionRatio >= 0.1
  }, { threshold: [0, 0.1] })
  observer.observe(artwork.value)
  if (Capacitor.isNativePlatform()) {
    nativeListener = NativeApp.addListener('appStateChange', ({ isActive }) => {
      appActive.value = isActive
    }).catch(() => undefined)
  }
})

onBeforeUnmount(() => {
  video.value?.pause()
  observer?.disconnect()
  preference?.removeEventListener('change', updatePreference)
  document.removeEventListener('visibilitychange', updateVisibility)
  window.removeEventListener('pagehide', onPageHide)
  window.removeEventListener('pageshow', updateVisibility)
  window.removeEventListener(brandLaunchFinishedEvent, finishLaunch)
  void nativeListener?.then(listener => listener?.remove()).catch(() => undefined)
})
</script>

<template>
  <div ref="artwork" class="training-hero-art" aria-hidden="true">
    <img class="training-hero-image" src="/images/training-ink.webp" alt="" width="1920" height="835"
      loading="eager" fetchpriority="high" decoding="async" />
    <video v-if="showVideo" ref="video" class="training-hero-motion" :class="{ 'is-playing': playing }"
      :src="motionSource" width="1536" height="668" muted loop playsinline preload="none"
      disablepictureinpicture tabindex="-1" @playing="revealFrame" @pause="playing = false" @error="failed = true" />
  </div>
</template>

<style scoped>
.training-hero-image { display: block; inline-size: 100%; block-size: auto; }
.training-hero-motion {
  position: absolute;
  inset: 0;
  inline-size: 100%;
  block-size: 100%;
  object-fit: cover;
  pointer-events: none;
  opacity: 0;
}
.training-hero-motion.is-playing { opacity: 1; transition: opacity 160ms ease-out; }

@media (prefers-reduced-motion: reduce) {
  .training-hero-motion { display: none; }
}
</style>
