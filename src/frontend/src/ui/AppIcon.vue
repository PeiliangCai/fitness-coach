<script setup lang="ts">
defineProps<{
  name: 'training' | 'running' | 'meals' | 'coach' | 'account' | 'check' | 'offline' | 'sync' | 'clock' | 'alert'
    | 'arrow-right' | 'close' | 'calendar' | 'list' | 'file-plus' | 'activity' | 'bell' | 'headphones' | 'waveform' | 'music-note'
    | 'chevron-right' | 'chevron-left' | 'plan' | 'wallet' | 'device' | 'lock' | 'edit'
}>()
</script>

<template>
  <svg class="app-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"
    stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
    <template v-if="name === 'training'">
      <path d="M2.5 12H5m3.5 0h7m3.5 0h2.5" />
      <rect x="5" y="6" width="3.5" height="12" rx="1" />
      <rect x="15.5" y="6" width="3.5" height="12" rx="1" />
    </template>
    <template v-else-if="name === 'running'">
      <circle cx="15.5" cy="4" r="2" />
      <path d="m4.5 10 3.1-3.2 4.7 1 3.1 4.1H20m-7.7-4.1-3.5 6.1 5 2.7 1.5 5M9 14l-3 4H2" />
    </template>
    <path v-else-if="name === 'meals'" d="M3 11h18a8 8 0 0 1-8 8h-2a8 8 0 0 1-8-8Zm5 9h8M9 7l1-3m4 3 1-3" />
    <path v-else-if="name === 'coach'" d="M6 4.5h12a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-7l-5 3v-3a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2Zm2 5h8m-8 3.5h5" />
    <template v-else-if="name === 'account'">
      <circle cx="12" cy="8" r="3.5" />
      <path d="M4.5 20v-1a4 4 0 0 1 4-4h7a4 4 0 0 1 4 4v1" />
    </template>
    <path v-else-if="name === 'check'" d="m5 12 4 4L19 6" />
    <path v-else-if="name === 'offline'" d="m3 3 18 18M3 9a15 15 0 0 1 3.5-2m4.2-1.2A15 15 0 0 1 21 9M6 13a10 10 0 0 1 4.2-2m4 .1A10 10 0 0 1 18 13m-9 3.5a5 5 0 0 1 6 0m-3 3h.01" />
    <path v-else-if="name === 'sync'" d="M20 5v5h-5M4 19v-5h5m-4.5-4.5a8 8 0 0 1 13.2-3L20 10M4 14l2.3 3.5a8 8 0 0 0 13.2-3" />
    <template v-else-if="name === 'clock'">
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5v5l3 1.5" />
    </template>
    <template v-else-if="name === 'alert'">
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5v5m0 3.5h.01" />
    </template>
    <path v-else-if="name === 'arrow-right'" d="M4 12h15m-6-6 6 6-6 6" />
    <path v-else-if="name === 'close'" d="m6 6 12 12M18 6 6 18" />
    <template v-else-if="name === 'calendar'">
      <rect x="4" y="6" width="16" height="14" rx="2" />
      <path d="M8 3.5V8m8-4.5V8M4 10.5h16" />
    </template>
    <path v-else-if="name === 'list'" d="M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01" />
    <path v-else-if="name === 'file-plus'" d="M6 3.5h8l4 4v11a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-13a2 2 0 0 1 2-2Zm8 0v4h4M8 14h6m-3-3v6" />
    <path v-else-if="name === 'activity'" d="M3 12h4l3-7 4 14 3-7h4" />
    <path v-else-if="name === 'bell'" d="M6 9a6 6 0 0 1 12 0c0 3 .5 5 2 6.5v1H4v-1C5.5 14 6 12 6 9Zm4 11a2 2 0 0 0 4 0" />
    <path v-else-if="name === 'headphones'" d="M4 14v-2a8 8 0 0 1 16 0v2m0 0v3a2 2 0 0 1-2 2h-1a1 1 0 0 1-1-1v-3a1 1 0 0 1 1-1Zm-16 0v3a2 2 0 0 0 2 2h1a1 1 0 0 0 1-1v-3a1 1 0 0 0-1-1Z" />
    <path v-else-if="name === 'waveform'" d="M4 10.5v3M8 7.5v9M12 4.5v15M16 8.5v7M20 10.5v3" />
    <template v-else-if="name === 'music-note'">
      <path d="M9 17V6l10-2v11M9 9l10-2" />
      <ellipse cx="6.5" cy="17" rx="2.5" ry="1.8" />
      <ellipse cx="16.5" cy="15" rx="2.5" ry="1.8" />
    </template>
    <path v-else-if="name === 'chevron-right'" d="m9 5 7 7-7 7" />
    <path v-else-if="name === 'chevron-left'" d="m15 5-7 7 7 7" />
    <template v-else-if="name === 'plan'">
      <rect x="5" y="4.5" width="14" height="16" rx="2" />
      <path d="M9 4.5V3m6 1.5V3m-6 7h6m-6 4h6m-6 3h3" />
    </template>
    <path v-else-if="name === 'wallet'" d="M20 9V7a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2m0 0v10a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2m-16-8a2 2 0 0 0 2 2h14a1 1 0 0 1 1 1v4a1 1 0 0 1-1 1h-4a3 3 0 0 1 0-6m.5 3h.01" />
    <template v-else-if="name === 'device'">
      <rect x="6.5" y="3.5" width="11" height="17" rx="2.5" />
      <path d="M11 17.5h2" />
    </template>
    <template v-else-if="name === 'lock'">
      <rect x="5" y="10" width="14" height="10" rx="2" />
      <path d="M8 10V7a4 4 0 0 1 8 0v3m-4 4.25v1.5" />
    </template>
    <path v-else-if="name === 'edit'" d="m13 6 5 5M5 19l4.5-1 10-10a1.7 1.7 0 0 0 0-2.4l-1.1-1.1a1.7 1.7 0 0 0-2.4 0l-10 10L5 19Z" />
  </svg>
</template>
