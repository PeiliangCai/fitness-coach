<script setup lang="ts">
import { computed, ref } from 'vue'
import { client } from '../../core/client'
import { profileId, type Profile } from '../records/types'

const props = defineProps<{ settings?: boolean }>()
const allowed = computed(() => client.get<Profile>('profile', profileId)?.data.aiConsent === true)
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
  } catch {
    error.value = '暂时无法保存授权选择。请重试。'
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <section v-if="props.settings || !allowed" class="ai-permission" aria-label="AI 数据使用授权">
    <header class="permission-heading">
      <h3>{{ settings ? '数据使用授权' : '开启 AI 建议' }}</h3>
      <p class="section-subtitle" role="status">{{ allowed ? '已开启' : '未开启' }}</p>
    </header>
    <template v-if="!dismissed || settings">
      <p class="section-subtitle">
        为了给出建议，教练会在线处理你提供的对话和偏好，以及相关的个人资料、体测和训练记录。
        估算一餐时，会在线处理这餐的食物、份量、备注和你选择的答案。
        整理截图课程时，会在线处理你确认提交的识别文字。
      </p>
      <p class="section-subtitle">对话和草案会随个人账号同步。你可以随时在「我的」更改授权。离线时也能保存训练、体测和餐食。</p>
      <div class="actions">
        <button v-if="allowed" type="button" class="button secondary" :disabled="saving" @click="setPermission(false)">关闭 AI 建议</button>
        <template v-else>
          <button type="button" class="button secondary" :disabled="saving" @click="setPermission(true)">{{ saving ? '正在保存…' : '同意并开启' }}</button>
          <button v-if="!settings" type="button" class="button ghost" :disabled="saving" @click="dismissed = true">暂不开启</button>
        </template>
      </div>
    </template>
    <button v-else type="button" class="button secondary read-permission" @click="dismissed = false">查看发送内容</button>
    <p v-if="error" class="error-text" role="alert">{{ error }}</p>
  </section>
</template>

<style scoped>
.ai-permission {
  display: grid;
  gap: .625rem;
  padding: .875rem;
  border-inline-start: 3px solid var(--accent);
  background: var(--surface-tint);
}
.permission-heading {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: baseline;
  gap: .25rem .625rem;
}
.permission-heading .section-subtitle { color: var(--accent); }
.read-permission { justify-self: start; }
</style>
