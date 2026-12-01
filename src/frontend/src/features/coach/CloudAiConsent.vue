<script setup lang="ts">
import { computed, ref } from 'vue'
import { client } from '../../core/client'
import { isLocalService } from '../../ui/serviceMode'
import { profileId, type Profile } from '../records/types'
import { errorMessage } from '../records/validation'

const props = defineProps<{ settings?: boolean }>()
const allowed = computed(() => client.get<Profile>('profile', profileId)?.data.aiConsent === true)
const localService = computed(() => isLocalService(client.state.session?.userId))
const fixedCoach = computed(() => client.state.online && client.state.coachMode === 'fixed')
const dismissed = ref(false)
const saving = ref(false)
const error = ref('')

async function setPermission(value: boolean) {
  if (saving.value) return
  saving.value = true
  error.value = ''
  try {
    const profile = client.get<Profile>('profile', profileId)?.data
    await client.save('profile', profileId, { ...profile, aiConsent: value } satisfies Profile)
  } catch (failure) {
    error.value = errorMessage(failure)
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <section v-if="props.settings || !allowed" class="card" aria-label="云端 AI 授权">
    <div class="section-head">
      <h2>云端 AI</h2>
      <span class="badge">{{ allowed ? '已开启' : '未开启' }}</span>
    </div>
    <template v-if="!dismissed || settings">
      <p v-if="localService" class="information">当前使用测试短信登录。</p>
      <p v-if="fixedCoach" class="section-subtitle">本机固定教练处理演练数据，用量只记入演练账本。</p>
      <p class="section-subtitle">
        使用 AGICTO 实时模型时，教练请求会发送为本次提供的意向、个人资料、体测、训练或饮食记录。
        实时估餐会发送食物名称、份量、备注和你选择的澄清答案。
      </p>
      <p class="section-subtitle">离线或关闭云端 AI 时，可继续保存训练、体测和餐食，待估算餐食会保留。</p>
      <div class="actions">
        <button v-if="allowed" type="button" class="button secondary" :disabled="saving" @click="setPermission(false)">关闭云端 AI</button>
        <template v-else>
          <button type="button" class="button solid" :disabled="saving" @click="setPermission(true)">同意并开启</button>
          <button v-if="!settings" type="button" class="button ghost" :disabled="saving" @click="dismissed = true">暂不开启</button>
        </template>
      </div>
    </template>
    <button v-else type="button" class="button secondary" @click="dismissed = false">查看发送内容</button>
    <p v-if="error" class="error-text" role="alert">{{ error }}</p>
  </section>
</template>
