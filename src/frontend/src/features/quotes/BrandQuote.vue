<script setup lang="ts">
import { App as NativeApp } from '@capacitor/app'
import { Capacitor } from '@capacitor/core'
import type { PluginListenerHandle } from '@capacitor/core'
import { computed, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue'
import { appName } from '../../core/brand'
import AppBrand from '../../ui/AppBrand.vue'
import AppIcon from '../../ui/AppIcon.vue'
import BottomSheet from '../../ui/BottomSheet.vue'
import type { XiaotaTranscript } from './xiaotaVoice'

const props = defineProps<{ source: string; transcript?: XiaotaTranscript; page: string; active: boolean; poster?: boolean }>()
const trigger = ref<HTMLButtonElement>()
const audio = ref<HTMLAudioElement>()
const open = ref(false)
const playing = ref(false)
const starting = ref(false)
const error = ref('')
const headingId = useId()
const playbackLabel = computed(() => {
  if (starting.value || playing.value) return '暂停'
  const player = audio.value
  return player && !player.ended && player.currentTime > 0 ? '继续播放' : '播放'
})
let attempt = 0
let nativeSubscription: Promise<PluginListenerHandle | undefined> | undefined

function pause() {
  attempt += 1
  audio.value?.pause()
  starting.value = false
  playing.value = false
}

function close() {
  pause()
  open.value = false
}

function show() {
  if (!props.active) return
  error.value = ''
  open.value = true
}

function syncPlayback() {
  const player = audio.value
  playing.value = Boolean(player && !player.paused && !player.ended)
}

async function play(fromStart = false) {
  const player = audio.value
  if (!open.value || !props.active || !player) return
  const current = ++attempt
  error.value = ''
  starting.value = true
  try {
    if (fromStart || player.ended) player.currentTime = 0
    await player.play()
  } catch {
    if (current === attempt) playbackFailed()
  } finally {
    if (current === attempt) {
      starting.value = false
      syncPlayback()
    }
  }
}

function playbackFailed() {
  pause()
  if (open.value) error.value = '这段原声暂时无法播放。'
}

function togglePlayback() {
  if (starting.value || playing.value) pause()
  else void play()
}

watch(() => props.active, active => { if (!active) close() }, { flush: 'sync' })
watch(() => props.page, close, { flush: 'sync' })

onMounted(() => {
  window.addEventListener('pagehide', close)
  if (Capacitor.isNativePlatform()) {
    nativeSubscription = NativeApp.addListener('appStateChange', ({ isActive }) => {
      if (!isActive) close()
    }).catch(() => undefined)
  }
})

onBeforeUnmount(() => {
  close()
  window.removeEventListener('pagehide', close)
  void nativeSubscription?.then(listener => listener?.remove()).catch(() => undefined)
})
</script>

<template>
  <button ref="trigger" class="brand-quote" :class="{ 'brand-quote-poster': poster }" type="button"
    aria-haspopup="dialog" :aria-expanded="open"
    :aria-label="`${appName}，打开小塔语录`" @click="show">
    <AppBrand :poster="poster" />
    <AppIcon name="waveform" />
  </button>

  <BottomSheet :open="open" title="小塔语录" :heading-id="headingId" :return-focus="trigger" centered @close="close">
    <audio v-if="open" ref="audio" :src="source" preload="metadata"
      @playing="syncPlayback" @pause="syncPlayback" @ended="syncPlayback" @error="playbackFailed"></audio>
    <figure v-if="transcript" class="quote-copy">
      <figcaption v-if="transcript.isExcerpt">语录节选</figcaption>
      <blockquote class="quote-transcript">{{ transcript.text }}</blockquote>
    </figure>
    <div class="quote-controls">
      <button type="button" class="button primary" @click="togglePlayback">{{ playbackLabel }}</button>
      <button type="button" class="button secondary" @click="play(true)">重播</button>
    </div>
    <p v-if="error" class="error-text" role="status">{{ error }}</p>
  </BottomSheet>
</template>

<style scoped>
.brand-quote {
  display: inline-flex;
  align-items: center;
  gap: var(--space-8);
  min-block-size: var(--touch-target);
  border: 0;
  border-radius: var(--radius);
  padding: 0 var(--space-4) 0 0;
  color: inherit;
  background: transparent;
  font: inherit;
  cursor: pointer;
}
.brand-quote > .app-icon {
  flex: none;
  inline-size: 1.125rem;
  block-size: 1.125rem;
  color: var(--accent-dark);
}
.brand-quote:active { background: var(--accent-soft); }
.brand-quote-poster > .app-icon { color: var(--accent-on-dark); }
.brand-quote-poster:focus-visible { outline-color: var(--accent-on-dark); }
.brand-quote-poster:active { background: #ffffff18; }
.quote-copy {
  display: grid;
  gap: var(--space-8);
  margin: 0 0 var(--space-16);
}
.quote-copy figcaption {
  color: var(--muted);
  font-size: .8125rem;
}
.quote-transcript {
  margin: 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  text-wrap: pretty;
}
.quote-controls {
  display: flex;
  flex-wrap: wrap;
  gap: var(--space-8);
}
</style>
