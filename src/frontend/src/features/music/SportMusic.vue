<script lang="ts">
import { reactive } from 'vue'
import type { MusicApp } from '../../platform/run'

const lastUsedByAccount = reactive(new Map<string, MusicApp>())
</script>

<script setup lang="ts">
import { computed, nextTick, ref, useId, watch } from 'vue'
import { client } from '../../core/client'
import AppIcon from '../../ui/AppIcon.vue'
import BottomSheet from '../../ui/BottomSheet.vue'
import { runHost } from '../../platform/run'

const services: [MusicApp, string][] = [
  ['kugou', '酷狗音乐'], ['qq', 'QQ 音乐'], ['netease', '网易云音乐'], ['kuwo', '酷我音乐'], ['apple', 'Apple Music'],
]
const accountKey = computed(() => {
  const account = client.state.session?.userId
  return account ? client.storageKey(account) : undefined
})
const lastUsed = computed(() => accountKey.value ? lastUsedByAccount.get(accountKey.value) : undefined)
const orderedServices = computed(() => {
  const recent = services.find(([key]) => key === lastUsed.value)
  return recent ? [recent, ...services.filter(service => service !== recent)] : services
})
const open = ref(false)
const launching = ref<MusicApp>()
const failed = ref<MusicApp>()
const anchor = ref<HTMLButtonElement>()
const heading = useId()
const lastUsedId = heading + '-last-used'
const failureId = heading + '-failure'

watch(accountKey, () => { open.value = false }, { flush: 'sync' })

function show() {
  failed.value = undefined
  open.value = true
}

async function launch(app: MusicApp, event: MouseEvent) {
  if (launching.value) return
  const account = accountKey.value
  const generation = client.state.resetGeneration
  const row = (event.currentTarget as HTMLButtonElement).parentElement
  const stillCurrent = () => accountKey.value === account && client.state.resetGeneration === generation
  launching.value = app
  failed.value = undefined
  try {
    await runHost.openMusicApp({ app })
    if (!stillCurrent()) return
    if (account) lastUsedByAccount.set(account, app)
    open.value = false
  } catch {
    if (!stillCurrent() || !open.value) return
    failed.value = app
    await nextTick()
    if (open.value && row?.isConnected) row.scrollIntoView({ block: 'nearest', behavior: 'instant' })
  } finally {
    launching.value = undefined
  }
}
</script>

<template>
  <button ref="anchor" type="button" class="listen" aria-haspopup="dialog" :aria-expanded="open" @click="show">
    <AppIcon name="headphones" />运动听歌
  </button>
  <BottomSheet :open="open" title="运动听歌" :heading-id="heading" :return-focus="anchor" @close="open = false">
    <p class="section-subtitle">前往音乐应用选歌，播放后切回修身录继续运动。</p>
    <ul class="music-list" role="list">
      <li v-for="[key, name] in orderedServices" :key="key" :class="'music-service-' + key">
        <button type="button" class="music-choice" :class="{ 'music-choice-recent': lastUsed === key }"
          :aria-label="name" :aria-disabled="!!launching" :aria-busy="launching === key"
          :aria-describedby="[lastUsed === key && lastUsedId, failed === key && failureId].filter(Boolean).join(' ') || undefined"
          @click="launch(key, $event)">
          <span class="service-note"><AppIcon name="music-note" /></span>
          <span class="service-label">
            {{ name }}
            <small v-if="lastUsed === key" :id="lastUsedId" class="music-recent">上次使用</small>
          </span>
          <AppIcon :name="launching === key ? 'sync' : 'chevron-right'" />
        </button>
        <p v-if="failed === key" :id="failureId" class="music-error" role="alert">
          无法打开{{ name }}。请重试或选择其他音乐应用。
        </p>
      </li>
    </ul>
  </BottomSheet>
</template>

<style scoped>
.listen,
.music-choice {
  display: flex;
  align-items: center;
  gap: var(--space-8);
  min-block-size: var(--touch-target);
  min-inline-size: var(--touch-target);
  border: 0;
  background: transparent;
  cursor: pointer;
  transition: background-color var(--press-duration) ease;
}
.listen {
  padding-inline: var(--space-8);
  border-radius: var(--radius);
  color: var(--teal);
  font-size: .875rem;
  font-weight: 700;
}
.listen .app-icon {
  flex: none;
  inline-size: 1.125rem;
  block-size: 1.125rem;
}
.music-list {
  margin: 0;
  padding: 0;
  list-style: none;
  border: 1px solid var(--line);
  border-radius: var(--radius);
}
.music-list li {
  padding: var(--space-4);
}
.music-list li + li {
  border-block-start: 1px solid var(--line-subtle);
}
.music-choice {
  inline-size: 100%;
  padding: var(--space-8);
  border-radius: .65rem;
  color: var(--ink);
  text-align: start;
  font-weight: 650;
}
.music-choice[aria-disabled='true'] { cursor: wait; }
.music-choice[aria-disabled='true'][aria-busy='false'] { color: var(--muted); }
.music-choice-recent { background: var(--teal-soft); }
.music-choice > .app-icon {
  flex: none;
  inline-size: 1rem;
  block-size: 1rem;
  margin-inline-start: auto;
  color: var(--muted);
}
.music-choice[aria-busy='true'] > .app-icon { color: var(--teal); }
.service-note {
  display: grid;
  place-items: center;
  flex: none;
  inline-size: 1.875rem;
  block-size: 1.875rem;
  border-radius: .55rem;
  color: var(--service-color);
  background: var(--service-tint);
}
.service-note .app-icon { inline-size: 1rem; block-size: 1rem; }
.music-service-kugou { --service-color: #285b88; --service-tint: #eaf1f8; }
.music-service-qq { --service-color: #42673e; --service-tint: #eaf2e5; }
.music-service-netease { --service-color: #a33b4a; --service-tint: #faeaee; }
.music-service-kuwo { --service-color: #80591e; --service-tint: #f8efd9; }
.music-service-apple { --service-color: #774e85; --service-tint: #f3eaf8; }
.service-label {
  display: flex;
  align-items: center;
  flex: auto;
  flex-wrap: wrap;
  gap: var(--space-4) var(--space-8);
  min-inline-size: 0;
  overflow-wrap: anywhere;
}
.music-recent {
  padding: 0 var(--space-8);
  border: 1px solid var(--line);
  border-radius: 1rem;
  color: var(--teal);
  font-size: .75rem;
  font-weight: 650;
}
.music-error {
  margin: 0 var(--space-8) var(--space-8);
  padding: var(--space-8);
  border-inline-start: 2px solid var(--danger);
  border-radius: .35rem;
  background: var(--surface-tint);
  color: var(--danger);
  font-size: .875rem;
  overflow-wrap: anywhere;
}
.listen:active,
.music-choice[aria-disabled='false']:active { background: var(--teal-pressed); }
@media (hover: hover) {
  .listen:hover:not(:active),
  .music-choice[aria-disabled='false']:hover:not(:active) { background: var(--teal-soft); }
}
@media (prefers-color-scheme: dark) {
  .music-service-kugou { --service-color: #a7d4ff; --service-tint: #293d50; }
  .music-service-qq { --service-color: #b0d6a7; --service-tint: #304234; }
  .music-service-netease { --service-color: #ffb8c2; --service-tint: #4d3139; }
  .music-service-kuwo { --service-color: #f7ce8a; --service-tint: #4a3b2a; }
  .music-service-apple { --service-color: #e5bdff; --service-tint: #40334b; }
}
@media (prefers-reduced-motion: reduce) {
  .listen,
  .music-choice { transition: none; }
}
</style>
