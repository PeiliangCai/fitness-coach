import { Capacitor, registerPlugin } from '@capacitor/core';
import type { PluginListenerHandle } from '@capacitor/core';
import { ApiError, invalidResponse } from '../core/api';
import type { FitnessApi, RequestSession } from '../core/api';
import type { PurchaseCatalogItem, PurchaseOutcome, PurchaseProduct, Wallet, WechatOrder, WechatPayment } from '../core/types';
import type { AccountStore, PendingWechatOrder } from '../storage/account-store';

export interface WechatBridge {
  status(): Promise<{ configured: boolean; installed: boolean }>;
  open(options: { orderId: string; payment: WechatPayment }): Promise<void>;
  lastReturn(): Promise<{ orderId: string; cancelled: boolean }>;
  addListener(event: 'paymentReturned', callback: () => void): Promise<PluginListenerHandle>;
}

export interface WechatResult {
  outcome: PurchaseOutcome;
  wallet?: Wallet;
}

const wechatPay = registerPlugin<WechatBridge>('FitnessWechatPay');
const money = new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY' });
export const nativeWechatAvailable = Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';

export class WechatPayments {
  private handledReturn = '';

  constructor(private readonly api: FitnessApi, private readonly store: AccountStore, private readonly bridge = wechatPay) {}

  observe(callback: () => void): Promise<PluginListenerHandle> {
    return this.bridge.addListener('paymentReturned', callback);
  }

  async products(auth: RequestSession): Promise<PurchaseProduct[]> {
    if (!(await this.bridge.status()).configured) return [];
    return (await this.api.purchaseCatalog(auth)).filter(
      (item): item is Extract<PurchaseCatalogItem, { platform: 'android' }> => item.platform === 'android',
    )
      .map(({ productId: id, title: name, priceCny, creditedCny }) => ({ id, name, displayPrice: money.format(priceCny), creditedCny }));
  }

  private async accept(auth: RequestSession, pending: PendingWechatOrder, order: WechatOrder): Promise<WechatResult> {
    if (pending.orderId && pending.orderId !== order.orderId) throw invalidResponse();
    let wallet = order.wallet;
    if (order.status === 'paid' && !wallet) wallet = await this.api.wallet(auth);
    await this.store.updateWechatOrder(auth.session, pending, order.orderId, order.status !== 'pending');
    if (order.status === 'paid') return { outcome: { status: 'credited', creditedCny: order.creditedCny }, wallet };
    if (order.status === 'closed') return { outcome: { status: 'cancelled' } };
    return { outcome: { status: 'pending' } };
  }

  async purchase(auth: RequestSession, productId: string): Promise<WechatResult> {
    const { configured, installed } = await this.bridge.status();
    if (!configured) throw new ApiError('PURCHASE_NOT_CONFIGURED', '此安装包尚未配置微信支付。');
    if (!installed) throw new ApiError('WECHAT_NOT_INSTALLED', '请先安装微信，再使用微信支付。');

    const pending = await this.store.openWechatOrder(auth.session, productId);
    const order = await this.api.createWechatOrder(auth, productId, pending.requestId);
    const result = await this.accept(auth, pending, order);
    if (result.outcome.status === 'pending') {
      if (!order.payment) throw invalidResponse();
      if (auth.signal.aborted) throw new ApiError('SESSION_CHANGED', '当前登录账号已变更。');
      if (this.handledReturn === order.orderId) this.handledReturn = '';
      await this.bridge.open({ orderId: order.orderId, payment: order.payment });
    }
    return result;
  }

  async recover(auth: RequestSession, report: (result: WechatResult) => void): Promise<boolean> {
    const pending = await this.store.wechatOrders(auth.session);
    if (!pending.length) return false;
    const lastReturn = await this.bridge.lastReturn();
    let failure: unknown;
    let stillPending = false;
    for (const item of pending) {
      try {
        const order = item.orderId ? await this.api.wechatOrder(auth, item.orderId) :
          await this.api.createWechatOrder(auth, item.productId, item.requestId);
        const result = await this.accept(auth, item, order);
        if (result.outcome.status === 'pending') stillPending = true;
        if (result.outcome.status !== 'pending') {
          report(result);
        } else if (lastReturn.cancelled && lastReturn.orderId === order.orderId && this.handledReturn !== order.orderId) {
          this.handledReturn = order.orderId;
          report({ outcome: { status: 'cancelled' } });
        }
      } catch (error) {
        if (auth.signal.aborted || error instanceof ApiError && (error.status === 401 || error.retryable)) throw error;
        failure = error;
      }
    }
    if (failure) throw failure;
    return stillPending;
  }
}
