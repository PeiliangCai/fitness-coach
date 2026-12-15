<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { ApiError } from '../../core/api'
import { client } from '../../core/client'
import type { AuthIntent, SmsChallenge } from '../../core/types'
import { appUpdates, stagedWebVersion, useUpdateGuard } from '../../platform/updates'
import AppBrand from '../../ui/AppBrand.vue'
import AppIcon from '../../ui/AppIcon.vue'
import { markLocalService } from '../../ui/serviceMode'
import BrandQuote from '../quotes/BrandQuote.vue'
import { xiaotaTranscript, xiaotaVoice } from '../quotes/xiaotaVoice'
import { errorMessage } from '../records/validation'

defineProps<{ quoteActive: boolean }>()
const emit = defineEmits<{ updates: [opener: HTMLElement] }>()

const intent = ref<AuthIntent>('login')
const modes = { login: '登录', register: '注册' } as const
const action = computed(() => modes[intent.value])
const phone = ref('')
const code = ref('')
const phoneField = ref<HTMLInputElement>()
const codeField = ref<HTMLInputElement>()
const request = ref<SmsChallenge & { phone: string; intent: AuthIntent; retryKey: string }>()
const busy = ref<'send' | 'enter'>()
const retrying = ref(false)
const error = ref<{ field: 'phone' | 'code' | 'form'; message: string; connection?: boolean; switchTo?: AuthIntent }>()
const updateStatus = appUpdates.status
const authDraft = computed(() => Boolean(phone.value.trim() || code.value.trim() || request.value))
const updateReady = computed(() => stagedWebVersion(updateStatus.value) !== undefined)
useUpdateGuard(() => busy.value ? 'busy' : authDraft.value ? 'draft' : undefined)

const nationalNumber = computed(() => phone.value.normalize('NFKC').replace(/[\s-]/g, '').replace(/^\+86/, ''))
const connectionNotice = computed(() => {
  if (!client.state.online) return { icon: 'offline', text: `当前离线，${action.value}需要联网。` } as const
  if (client.state.serviceStatus === 'unavailable') return { icon: 'alert', text: `暂时无法连接${action.value}服务。` } as const
})
const submitLabel = computed(() => {
  if (busy.value === 'send') return '正在发送…'
  if (busy.value === 'enter') return '正在验证…'
  if (error.value?.switchTo) return `去${modes[error.value.switchTo]}`
  if (!request.value) return '获取验证码'
  return intent.value === 'register' ? '注册并登录' : '登录'
})

watch([() => client.state.online, () => client.state.serviceStatus], ([online, service]) => {
  if (online && service === 'available' && error.value?.connection) error.value = undefined
})

function authError(failure: unknown) {
  const connection = failure instanceof ApiError && ['NETWORK_ERROR', 'OFFLINE'].includes(failure.code)
  if (connection && connectionNotice.value) return undefined
  const code = failure instanceof ApiError ? failure.code : undefined
  const switchTo = code === 'ACCOUNT_ALREADY_REGISTERED' ? 'login' : code === 'ACCOUNT_NOT_REGISTERED' ? 'register' : undefined
  const field = code === 'INVALID_SMS_CODE' ? 'code' : 'form'
  return { field, connection, message: errorMessage(failure), switchTo } as const
}

async function retryConnection() {
  if (retrying.value || busy.value) return
  retrying.value = true
  try {
    await client.retryConnection()
    if (!connectionNotice.value) {
      await nextTick()
      const field = request.value ? codeField.value : phoneField.value
      field?.focus()
    }
  } catch (failure) {
    error.value = authError(failure)
  } finally {
    retrying.value = false
  }
}

async function send() {
  if (busy.value) return
  const number = nationalNumber.value
  if (!request.value && !/^1[3-9]\d{9}$/.test(number)) {
    error.value = { field: 'phone', message: '请输入 11 位中国大陆手机号。' }
    phoneField.value?.focus()
    return
  }
  const destination = request.value?.phone ?? '+86' + number
  busy.value = 'send'
  error.value = undefined
  try {
    const selectedIntent = intent.value
    const retryKey = Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, '0')).join('')
    const sent = await client.requestSms(destination, selectedIntent)
    request.value = { ...sent, phone: destination, intent: selectedIntent, retryKey }
    code.value = ''
  } catch (failure) {
    error.value = authError(failure)
    return
  } finally {
    busy.value = undefined
  }
  await nextTick()
  codeField.value?.focus()
}

async function enter() {
  const challenge = request.value
  if (busy.value || !challenge) return
  const verification = code.value.normalize('NFKC').trim()
  if (!/^\d{6}$/.test(verification)) {
    error.value = { field: 'code', message: '请输入短信中的 6 位数字验证码。' }
    codeField.value?.focus()
    return
  }
  busy.value = 'enter'
  error.value = undefined
  try {
    const loggedIn = await client.verifySms(challenge.phone, challenge.requestId, verification, challenge.intent, challenge.retryKey)
    if (challenge.devCode) markLocalService(loggedIn.userId)
  } catch (failure) {
    error.value = authError(failure)
    if (error.value?.switchTo) code.value = ''
  } finally {
    busy.value = undefined
  }
  if (error.value?.field === 'code') {
    await nextTick()
    codeField.value?.focus()
  }
}

async function changeNumber() {
  if (busy.value) return
  request.value = undefined
  error.value = undefined
  code.value = ''
  await nextTick()
  phoneField.value?.focus()
}

function chooseMode(next: AuthIntent) {
  if (busy.value || next === intent.value) return
  intent.value = next
  void changeNumber()
}

function submit() {
  const next = error.value?.switchTo
  if (next) chooseMode(next)
  else if (request.value) void enter()
  else void send()
}

function cancelAuthEdit() {
  phoneField.value?.blur()
  codeField.value?.blur()
  phone.value = ''
  code.value = ''
  request.value = undefined
  error.value = undefined
}
</script>

<template>
  <main class="login">
    <header class="login-cover">
      <div class="login-art">
        <img class="login-photo" src="/images/training-ink.webp" alt="" width="1920" height="835" fetchpriority="high" />
      </div>
      <div class="login-brand">
        <BrandQuote v-if="xiaotaVoice" :source="xiaotaVoice" :transcript="xiaotaTranscript"
          page="login" :active="quoteActive" poster />
        <AppBrand v-else poster />
      </div>
    </header>

    <div class="login-panel">
      <form class="login-form" novalidate aria-labelledby="login-heading"
        :aria-busy="Boolean(busy)" @submit.prevent="submit">
        <div class="login-heading">
          <div class="login-title-row">
            <h1 id="login-heading">{{ request ? '输入验证码' : `手机号${action}` }}</h1>
            <button v-if="updateStatus" class="button ghost login-updates" type="button"
              aria-haspopup="dialog" @click="emit('updates', $event.currentTarget as HTMLElement)">版本与更新</button>
          </div>
          <p v-if="request" id="login-instructions">
            已向 <bdi dir="ltr">{{ request.phone }}</bdi> 发送验证码。{{ Math.ceil(request.expiresIn / 60) }} 分钟内有效。
          </p>
          <p v-else>仅支持中国大陆手机号。</p>
        </div>
        <div v-if="!request" class="login-modes" role="group" aria-label="账号操作">
          <button v-for="(label, mode) in modes" :key="mode" type="button" class="button"
            :aria-pressed="intent === mode" :disabled="Boolean(busy)" @click="chooseMode(mode)">{{ label }}</button>
        </div>

        <div v-if="connectionNotice || retrying" class="login-network">
          <p role="status"><AppIcon :name="connectionNotice?.icon ?? 'sync'" />
            {{ connectionNotice?.text ?? '正在检查连接…' }}</p>
          <button type="button" class="button ghost" :disabled="Boolean(busy) || retrying || client.state.checkingConnection"
            @click="retryConnection">{{ retrying || client.state.checkingConnection ? '检查中…' : '重试连接' }}</button>
        </div>
        <p v-if="request?.devCode" class="information">
          本机开发短信验证码 <strong>{{ request.devCode }}</strong>
        </p>

        <div v-if="!request" class="field">
          <label for="login-phone">手机号</label>
          <div class="login-phone" :class="{ 'login-invalid': error?.field === 'phone' }">
            <span class="login-country" aria-hidden="true">+86</span>
            <input id="login-phone" ref="phoneField" v-model="phone" type="tel" autocomplete="tel-national"
              inputmode="tel" enterkeyhint="go" required :readonly="Boolean(busy)" placeholder="输入 11 位手机号"
              :aria-invalid="error?.field === 'phone'" :aria-describedby="error?.field === 'phone' ? 'login-phone-error' : undefined"
              @input="error = undefined" />
          </div>
          <p v-if="error?.field === 'phone'" id="login-phone-error" class="error-text" role="alert">
            {{ error.message }}
          </p>
        </div>

        <div v-else class="field">
          <label for="login-code">短信验证码</label>
          <input id="login-code" ref="codeField" v-model="code" inputmode="numeric" autocomplete="one-time-code"
            enterkeyhint="go" required :readonly="Boolean(busy) || Boolean(error?.switchTo)" placeholder="输入 6 位验证码"
            :aria-invalid="error?.field === 'code'"
            :aria-describedby="error?.field === 'code' ? 'login-code-error login-instructions' : 'login-instructions'"
            @input="error = undefined" />
          <p v-if="error?.field === 'code'" id="login-code-error" class="error-text" role="alert">{{ error.message }}</p>
        </div>

        <p v-if="error?.field === 'form'" class="error-text" role="alert">{{ error.message }}</p>
        <button class="button primary login-submit" type="submit" :disabled="Boolean(busy)">
          <span>{{ submitLabel }}</span>
          <AppIcon name="arrow-right" />
        </button>
        <div v-if="request" class="login-help">
          <button v-if="!error?.switchTo" class="button ghost" type="button" :disabled="Boolean(busy)" @click="send">
            {{ busy === 'send' ? '正在发送…' : '重新发送' }}
          </button>
          <button class="button ghost" type="button" :disabled="Boolean(busy)" @click="changeNumber">返回修改手机号</button>
        </div>
        <button v-if="updateReady && authDraft" class="button ghost" type="button"
          :disabled="Boolean(busy)" @click="cancelAuthEdit">取消{{ action }}编辑</button>
      </form>
    </div>
    <p class="sr-only" role="status">
      {{ busy === 'send' ? '正在发送验证码' : busy === 'enter' ? '正在验证短信验证码' : '' }}
    </p>
  </main>
</template>

<style scoped>
.login {
  --login-gutter: clamp(16px, 6vw, var(--space-48));
  display: grid;
  grid-template-rows: auto 1fr;
  max-inline-size: var(--shell-width);
  min-block-size: 100vh;
  min-block-size: 100dvh;
  margin-inline: auto;
  background: var(--page);
  box-shadow: var(--shadow);
}
.login::before {
  position: fixed;
  z-index: 3;
  inset: 0 0 auto;
  block-size: var(--safe-top);
  background: var(--page);
  pointer-events: none;
  content: "";
}
.login-cover {
  display: grid;
  align-content: start;
  padding-block-start: var(--safe-top);
  background: var(--dark-panel);
  color: var(--on-dark);
}
.login-art { position: relative; min-inline-size: 0; }
.login-art::after {
  position: absolute;
  inset: 0;
  background: linear-gradient(0deg, var(--dark-panel), transparent 29%);
  pointer-events: none;
  content: "";
}
.login-photo {
  display: block;
  inline-size: 100%;
  block-size: auto;
}
.login-brand {
  padding-block: var(--space-4) var(--space-16);
  padding-inline: max(var(--login-gutter), calc(var(--safe-left) + var(--space-8)))
    max(var(--login-gutter), calc(var(--safe-right) + var(--space-8)));
}
.login-brand :deep(.app-brand) {
  flex-direction: row;
  align-items: center;
  gap: var(--space-12);
}
.login-brand :deep(.brand-wordmark) { font-size: clamp(1.75rem, calc(1.25rem + 3vw), 3.25rem); }
.login-panel {
  display: grid;
  align-items: start;
  padding-block: clamp(2.5rem, 10vw, 3.25rem) calc(var(--space-32) + max(var(--safe-bottom), var(--soft-keyboard-inset, 0px)));
  padding-inline: max(var(--login-gutter), calc(var(--safe-left) + var(--space-8)))
    max(var(--login-gutter), calc(var(--safe-right) + var(--space-8)));
}
.login-form {
  display: grid;
  gap: var(--space-12);
  inline-size: 100%;
  max-inline-size: 26rem;
  margin-inline: auto;
}
.login-heading {
  display: grid;
  gap: var(--space-4);
  margin-block-end: var(--space-4);
}
.login-title-row { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 0 var(--space-12); }
.login-updates { margin-inline-end: calc(-1 * var(--space-8)); padding-inline: var(--space-8); }
.login-heading h1 { font-size: clamp(1.5rem, calc(1.25rem + 1.5vw), 2rem); }
.login-heading p { color: var(--muted); font-size: .9375rem; }
.login-heading bdi { overflow-wrap: anywhere; font-variant-numeric: tabular-nums; }
.login-modes {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--space-4);
  padding: var(--space-4);
  border-radius: .875rem;
  background: var(--surface-tint);
}
.login-modes .button { color: var(--muted); }
.login-modes .button[aria-pressed="true"] {
  background: var(--white);
  color: var(--teal);
  box-shadow: 0 1px 3px #17221c26;
}
.login-modes .button:active { background: var(--teal-pressed); color: var(--teal); }

.login-phone {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  border: 1px solid var(--line-strong);
  border-radius: .75rem;
  background: var(--white);
}
.login-country {
  display: grid;
  place-items: center;
  padding-inline: var(--space-12) var(--space-4);
  color: var(--muted);
  font-size: .9375rem;
  font-variant-numeric: tabular-nums;
}
.login-phone input { border: 0; background: transparent; }
.login-phone:focus-within { outline: 2px solid var(--teal); outline-offset: 2px; }
.login-phone input:focus-visible { outline: 0; }
.login-invalid, #login-code[aria-invalid="true"] { border-color: var(--danger); }
.login-network {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: var(--space-8);
  padding: var(--space-8) var(--space-12);
  border-radius: .5rem;
  background: var(--warning-soft);
  color: var(--warning);
  font-size: .875rem;
}
.login-network p { display: flex; align-items: center; gap: var(--space-8); }
.login-network .app-icon { inline-size: 1rem; block-size: 1rem; }
.login-network .button { color: inherit; min-block-size: max(48px, var(--touch-target)); }

.login-submit {
  position: relative;
  min-block-size: max(3.25rem, var(--touch-target));
  margin-block-start: var(--space-4);
  padding-inline: 2.5rem;
  font-size: 1rem;
}
.login-submit > .app-icon { position: absolute; inset-inline-end: var(--space-12); inline-size: 1.125rem; }
.login-help { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: var(--space-8); }
.login-help .button { flex: 1 1 auto; }

@media (hover: hover) {
  .login-modes .button:hover:not([aria-pressed="true"]):enabled { background: var(--teal-soft); }
}
@media (min-width: 48rem), (min-width: 39rem) and (max-height: 33rem) {
  .login { grid-template: 1fr / minmax(0, 1fr) minmax(0, 1fr); max-inline-size: 72rem; }
  .login-cover { align-content: center; }
  .login-art::after {
    background: linear-gradient(0deg, var(--dark-panel), transparent 23%, transparent 90%, var(--dark-panel));
  }
  .login-brand { padding-block-end: calc(var(--login-gutter) + var(--safe-bottom)); }
  .login-panel { align-items: center; padding-block-start: calc(var(--space-32) + var(--safe-top)); }
}
</style>
