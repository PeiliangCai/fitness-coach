<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { ApiError } from '../../core/api'
import { client } from '../../core/client'
import type { PurchaseOutcome, PurchaseProduct } from '../../core/types'
import { errorMessage } from '../records/validation'

const busy = ref(false)
const error = ref('')
const showPurchase = ref(false)
const products = ref<PurchaseProduct[]>()
const purchaseBusy = ref(false)
const purchaseNotice = ref('')
const purchaseError = ref('')
const pendingPurchase = ref(false)
const purchaseChannel = computed(() => {
  if (client.state.purchasePlatform === 'android') return '微信支付'
  if (client.state.purchasePlatform === 'ios') return 'Apple 应用内购买'
  return '充值'
})
const currency = new Intl.NumberFormat('zh-CN', {
  style: 'currency', currency: 'CNY', minimumFractionDigits: 2, maximumFractionDigits: 6,
})

async function submit(action: () => Promise<unknown>) {
  if (busy.value) return
  error.value = ''
  busy.value = true
  try {
    await action()
  } catch (failure) {
    error.value = errorMessage(failure)
  } finally {
    busy.value = false
  }
}

async function purchaseAction(action: () => Promise<void>) {
  if (purchaseBusy.value) return
  purchaseBusy.value = true
  purchaseError.value = ''
  purchaseNotice.value = ''
  try {
    await action()
  } catch (failure) {
    const code = failure instanceof ApiError ? failure.code : ''
    if (code === 'PURCHASE_NOT_CONFIGURED') {
      products.value = []
      purchaseError.value = ''
    } else if (code === 'WECHAT_NOT_INSTALLED') {
      purchaseError.value = '此设备尚未安装微信。安装后可使用微信支付。'
    } else if (code === 'WECHAT_OPEN_FAILED') {
      purchaseError.value = '暂时无法打开微信，请稍后重试。'
    } else {
      purchaseError.value = errorMessage(failure)
    }
  } finally {
    purchaseBusy.value = false
  }
}

function loadProducts() {
  return purchaseAction(async () => {
    products.value = await client.listPurchaseProducts()
  })
}

async function togglePurchases() {
  showPurchase.value = !showPurchase.value
  if (showPurchase.value && client.state.purchaseAvailable && client.state.online) await loadProducts()
}

function buy(productId: string) {
  return purchaseAction(async () => {
    displayOutcome(await client.purchase(productId))
  })
}

function displayOutcome(result: PurchaseOutcome) {
  pendingPurchase.value = result.status === 'pending'
  if (result.status === 'credited') {
    purchaseNotice.value = `已到账 ${currency.format(result.creditedCny)}。`
  } else if (result.status === 'cancelled') {
    purchaseNotice.value = '已取消本次购买。'
  } else {
    purchaseNotice.value = '订单等待确认。服务端核实后会更新余额。'
  }
}

function retryPurchases() {
  return purchaseAction(async () => {
    const previous = client.state.purchaseOutcome
    await client.retryPurchases()
    await client.refreshWallet()
    const latest = client.state.purchaseOutcome
    if (latest && latest !== previous) displayOutcome(latest)
    else purchaseNotice.value = '已查询待确认订单并刷新余额。'
  })
}

watch(() => client.state.purchaseOutcome, (result) => {
  if (result) displayOutcome(result)
})

onMounted(() => {
  if (client.state.online && !client.state.wallet) void submit(() => client.refreshWallet())
})
</script>

<template>
  <section id="ai-wallet" class="card" aria-labelledby="wallet-heading">
    <div class="section-head">
      <h2 id="wallet-heading">AI 额度</h2>
      <button type="button" class="button ghost" :disabled="busy || !client.state.online" @click="submit(() => client.refreshWallet())">刷新</button>
    </div>
    <dl class="balance-grid">
      <div><dt>本月基础档赠额余额</dt><dd>{{ client.state.wallet ? currency.format(client.state.wallet.giftCny) : '—' }}</dd></div>
      <div><dt>充值余额</dt><dd>{{ client.state.wallet ? currency.format(client.state.wallet.paidCny) : '—' }}</dd></div>
    </dl>
    <p class="section-subtitle">基础档每月赠额 10 元。高级档使用充值余额。</p>
    <p v-if="client.state.online && client.state.coachMode === 'fixed'" class="information">当前显示本机演练账本。</p>
    <div class="wallet-setting">
      <div class="stack-tight">
        <h3 id="auto-paid">餐食自动估算可用充值余额</h3>
        <p class="section-subtitle">关闭时，赠额用完的餐食会保存为待估算。</p>
      </div>
      <button type="button" role="switch" aria-labelledby="auto-paid"
        :aria-checked="client.state.wallet?.autoPaidMeals ?? false"
        class="button secondary" :disabled="busy || !client.state.online || !client.state.wallet"
        @click="submit(() => client.setAutoPaidMeals(!client.state.wallet?.autoPaidMeals))">
        {{ client.state.wallet?.autoPaidMeals ? '开启' : '关闭' }}
      </button>
    </div>
    <div class="actions">
      <button type="button" class="button secondary" :aria-expanded="showPurchase" aria-controls="wallet-products"
        :disabled="purchaseBusy" @click="togglePurchases">充值</button>
    </div>
    <div v-if="showPurchase" id="wallet-products" class="inset stack">
      <h3>{{ purchaseChannel }}</h3>
      <p v-if="!client.state.purchaseAvailable" class="section-subtitle">当前设备没有可用的充值渠道。</p>
      <template v-else>
        <p v-if="!client.state.online" class="section-subtitle">联网后可以查看充值商品或查询订单。</p>
        <p v-else-if="purchaseBusy && !products" role="status" class="section-subtitle">正在读取商品…</p>
        <p v-else-if="products?.length === 0" role="status" class="section-subtitle">当前渠道尚无可用的充值商品。</p>
        <ul v-if="products?.length" class="divider-list">
          <li v-for="product in products" :key="product.id" class="section-head">
            <div>
              <h4>{{ product.name }}</h4>
              <p class="section-subtitle">到账额度 {{ currency.format(product.creditedCny) }}</p>
            </div>
            <button type="button" class="button solid" :aria-label="product.name + ' 支付 ' + product.displayPrice"
              :disabled="purchaseBusy || !client.state.online" @click="buy(product.id)">{{ product.displayPrice }}</button>
          </li>
        </ul>
        <div class="actions">
          <button v-if="!products?.length" type="button" class="button secondary"
            :disabled="purchaseBusy || !client.state.online" @click="loadProducts">重新获取商品</button>
          <button v-if="pendingPurchase || client.state.purchaseError" type="button" class="button secondary"
            :disabled="purchaseBusy || !client.state.online" @click="retryPurchases">查询待确认订单</button>
        </div>
        <p v-if="purchaseNotice" role="status" class="section-subtitle">{{ purchaseNotice }}</p>
        <p v-if="purchaseError || client.state.purchaseError" role="alert" class="error-text">
          {{ purchaseError || client.state.purchaseError }}
        </p>
      </template>
    </div>
    <p v-if="error" class="error-text" role="alert">{{ error }}</p>
  </section>
</template>

<style scoped>
.balance-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
.balance-grid > div { padding: 11px; border-radius: 12px; background: #f0f4ec; }
.balance-grid dt { color: var(--muted); font-size: .76rem; }
.balance-grid dd { margin-top: 5px; font-size: clamp(1rem, 5vw, 1.65rem); font-weight: 800; letter-spacing: -.045em; overflow-wrap: anywhere; font-variant-numeric: tabular-nums; }
.wallet-setting { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding-top: 12px; border-top: 1px solid var(--line); }
.wallet-setting button { white-space: nowrap; }
</style>
