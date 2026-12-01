<script setup lang="ts">
import { computed, ref } from 'vue'
import { client } from '../../core/client'
import { markLocalService } from '../../ui/serviceMode'
import { errorMessage } from '../records/validation'

const phone = ref('')
const code = ref('')
const request = ref<{ requestId: string; expiresIn: number; devCode?: string; phone: string }>()
const busy = ref(false)
const error = ref('')
const invalidPhone = ref(false)

const nationalNumber = computed(() => phone.value.replace(/[\s-]/g, '').replace(/^\+86/, ''))

async function send() {
  if (busy.value) return
  const number = nationalNumber.value
  if (!/^1[3-9]\d{9}$/.test(number)) {
    invalidPhone.value = true
    error.value = ''
    return
  }
  busy.value = true
  error.value = ''
  try {
    const destination = '+86' + number
    const sent = await client.requestSms(destination)
    request.value = { ...sent, phone: destination }
    code.value = ''
  } catch (failure) {
    error.value = errorMessage(failure)
  } finally {
    busy.value = false
  }
}

async function enter() {
  if (busy.value || !request.value) return
  const verification = code.value.trim()
  if (!/^\d+$/.test(verification)) {
    error.value = '请输入短信中的数字验证码。'
    return
  }
  busy.value = true
  error.value = ''
  try {
    const challenge = request.value
    const loggedIn = await client.verifySms(challenge.phone, challenge.requestId, verification)
    if (challenge.devCode) markLocalService(loggedIn.userId)
  } catch (failure) {
    error.value = errorMessage(failure)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <main class="login">
    <header class="login-heading">
      <div class="brand"><span class="brand-mark" aria-hidden="true"><i></i><i></i><i></i></span>训练搭档</div>
      <h1>手机号登录</h1>
      <p>在手机上记录训练、餐食和体测。</p>
    </header>
    <div class="login-content">
      <form v-if="!request" class="card" @submit.prevent="send">
        <label class="field">中国大陆手机号
          <span class="phone-field">
            <span aria-hidden="true">+86</span>
            <input v-model="phone" type="tel" autocomplete="tel-national" inputmode="tel" required placeholder="输入手机号"
              :aria-invalid="invalidPhone" :aria-describedby="invalidPhone ? 'phone-format-error' : undefined"
              @input="invalidPhone = false" />
          </span>
        </label>
        <p v-if="invalidPhone" id="phone-format-error" class="error-text" role="alert">请输入 11 位数字，首位为 1，第二位为 3–9。</p>
        <button class="button solid" type="submit" :disabled="busy">{{ busy ? '正在发送…' : '获取验证码' }}</button>
      </form>
      <form v-else class="card" @submit.prevent="enter">
        <p class="muted">发送至 {{ request.phone }}，验证码 {{ Math.ceil(request.expiresIn / 60) }} 分钟内有效。</p>
        <p v-if="request.devCode" class="information">本机开发短信验证码 <strong>{{ request.devCode }}</strong></p>
        <label class="field">验证码
          <input v-model="code" inputmode="numeric" autocomplete="one-time-code" required />
        </label>
        <button type="submit" class="button solid" :disabled="busy">{{ busy ? '正在验证…' : '登录' }}</button>
        <div class="actions actions-fill">
          <button type="button" class="button secondary" :disabled="busy" @click="send">重新发送</button>
          <button type="button" class="button ghost" :disabled="busy" @click="request = undefined; error = ''">更换手机号</button>
        </div>
      </form>
      <p v-if="error" class="error-text" role="alert">{{ error }}</p>
    </div>
  </main>
</template>

<style scoped>
.login { max-width: 650px; min-height: 100vh; min-height: 100dvh; margin: auto; background: var(--page); box-shadow: var(--shadow); }
.login-heading {
  display: grid;
  gap: 10px;
  padding: calc(28px + env(safe-area-inset-top, 0px)) clamp(20px, 6vw, 38px) 54px;
  background: linear-gradient(140deg, #17362a 49%, #29543b);
  color: var(--white);
}
.login-heading .brand { margin-bottom: 27px; }
.login-heading h1 { font-size: clamp(2.45rem, 10vw, 4.3rem); }
.login-heading p { color: #d7e5d8; }
.login-content { display: grid; gap: 12px; padding: clamp(18px, 5vw, 32px); }
.phone-field { display: grid; grid-template-columns: auto minmax(0, 1fr); align-items: center; gap: 8px; }
.phone-field > span { padding: 0 12px; min-height: 46px; display: grid; place-items: center; border-radius: 10px; background: #eff4ec; }
</style>
