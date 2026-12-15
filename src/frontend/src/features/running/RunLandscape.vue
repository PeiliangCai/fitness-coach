<script setup lang="ts">
import { useId } from 'vue'
defineProps<{ locating: boolean; starting: boolean }>()
const id = useId()
</script>

<template>
  <svg viewBox="0 0 360 126" preserveAspectRatio="xMidYMid slice" class="hills" :class="{ starting }" aria-hidden="true">
    <defs>
      <linearGradient :id="id" x1="0" x2=".2" y1=".2" y2="1">
        <stop stop-color="#ffb074" /><stop offset="1" stop-color="#f67942" />
      </linearGradient>
    </defs>
    <g class="sun">
      <g stroke="#f1ba82" stroke-width=".7" fill="none" :class="{ searching: locating }">
        <circle cx="251" cy="64" r="38" opacity=".5" />
        <circle cx="251" cy="64" r="50" opacity=".24" />
        <circle cx="251" cy="64" r="62" opacity=".13" />
      </g>
      <circle cx="251" cy="64" r="27" :fill="'url(#' + id + ')'" />
    </g>
    <path fill="#44615b" d="M0 47 18 50 33 44 53 49 74 63 102 70 133 56 162 65 184 52 201 44 219 47 246 67 282 77 322 66 360 57V126H0Z" />
    <path fill="#304c47" d="M0 59 28 67 56 65 75 75 88 69 102 72 121 65 147 44 156 43 185 62 199 63 217 75 246 81 275 68 311 49 327 45 350 32 360 34V126H0Z" />
    <path fill="#233e3a" d="M0 38 10 42 32 52 57 57 90 75 128 82 153 79 189 83 218 80 245 86 280 75 320 68 360 47V126H0Z" />
    <path fill="#142622" d="M0 75Q67 68 112 86T222 93Q293 78 360 77V126H0Z" />
    <g stroke="#a8cdc0" opacity=".24" fill="none" stroke-width=".65">
      <path v-for="i in 6" :key="i" :transform="'translate(0 ' + (i * 4) + ')'" d="M-20 78C90 58 106 104 176 94S337 60 390 82" />
    </g>
    <path d="M211 83C168 90 225 96 177 98Q107 102 92 126H47C111 88 223 106 189 92Q187 87 211 83" fill="#f1d0a3" opacity=".83"/>
    <path d="M59 23q5-2 9 3 3-6 9-6m10 13q3-1 6 2 2-5 6-4" fill="none" stroke="#d2d8c7" stroke-linecap="round"/>
  </svg>
</template>

<style scoped>
.hills { width:100%; display:block; overflow:hidden; }
@media (prefers-reduced-motion: no-preference) {
  .searching { transform-origin:251px 64px; animation:breathe 2s ease-in-out infinite alternate; }
  .sun { transition: transform 450ms ease-out; }
  .starting .sun { transform: translateY(-5px); }
  @keyframes breathe { from { transform:scale(.9); opacity:.32; } to { transform:scale(1.05); opacity:1; } }
}
</style>
