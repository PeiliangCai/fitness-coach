import { Capacitor, registerPlugin } from '@capacitor/core';
import type { PluginListenerHandle } from '@capacitor/core';
import { ApiError, invalidResponse } from '../core/api';
import type { FitnessApi, RequestSession } from '../core/api';
import type { PurchaseCredit, PurchaseProduct } from '../core/types';

export interface StoreReceipt {
  transactionId: string;
  signedTransaction: string;
}

type StoreOutcome = { status: 'approved'; receipt: StoreReceipt } | { status: 'pending' } | { status: 'cancelled' };

export interface PurchasesBridge {
  listProducts(options: { productIds: string[] }): Promise<{ products: Omit<PurchaseProduct, 'creditedCny'>[] }>;
  purchase(options: { productId: string; userId: string }): Promise<StoreOutcome>;
  unfinished(options: { userId: string }): Promise<{ receipts: StoreReceipt[] }>;
  finish(options: { userId: string; transactionId: string }): Promise<void>;
  addListener(event: 'transactionAvailable', callback: (event: { userId: string }) => void): Promise<PluginListenerHandle>;
}

const storeKit = registerPlugin<PurchasesBridge>('FitnessPurchases');
export const nativePurchasesAvailable = Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'ios';

function ensureActive(auth: RequestSession): void {
  if (auth.signal.aborted) throw new ApiError('SESSION_CHANGED', '当前登录账号已变更。');
}

export class PurchaseService {
  private readonly processing = new Map<string, Promise<PurchaseCredit>>();

  constructor(private readonly api: FitnessApi, private readonly bridge = storeKit) {}

  observe(callback: (event: { userId: string }) => void): Promise<PluginListenerHandle> {
    return this.bridge.addListener('transactionAvailable', callback);
  }

  async products(auth: RequestSession): Promise<PurchaseProduct[]> {
    const available = (await this.api.purchaseCatalog(auth)).filter(({ platform }) => platform === 'ios');
    ensureActive(auth);
    if (!available.length) return [];
    const { products } = await this.bridge.listProducts({ productIds: available.map(({ productId }) => productId) });
    ensureActive(auth);
    const amounts = new Map(available.map(({ productId, creditedCny }) => [productId, creditedCny]));
    const list: PurchaseProduct[] = [];
    for (const product of products) {
      const creditedCny = amounts.get(product.id);
      if (creditedCny !== undefined) list.push({ ...product, creditedCny });
    }
    return list.sort((left, right) => left.creditedCny - right.creditedCny);
  }

  async open(auth: RequestSession, productId: string): Promise<StoreOutcome> {
    const catalog = await this.api.purchaseCatalog(auth);
    if (!catalog.some((product) => product.platform === 'ios' && product.productId === productId)) {
      throw new ApiError('PURCHASE_NOT_CONFIGURED', '该充值商品当前不可用。');
    }
    ensureActive(auth);
    return this.bridge.purchase({ productId, userId: auth.session.userId });
  }

  async outstanding(auth: RequestSession): Promise<StoreReceipt[]> {
    ensureActive(auth);
    const { receipts } = await this.bridge.unfinished({ userId: auth.session.userId });
    ensureActive(auth);
    return receipts;
  }

  async settle(auth: RequestSession, receipt: StoreReceipt): Promise<PurchaseCredit> {
    ensureActive(auth);
    const key = `${auth.session.userId}:${receipt.transactionId}`;
    const running = this.processing.get(key);
    if (running) return running;

    const request = (async () => {
      const credit = await this.api.verifyPurchase(auth, receipt.signedTransaction);
      if (credit.transactionId !== receipt.transactionId) throw invalidResponse();
      await this.bridge.finish({ userId: auth.session.userId, transactionId: receipt.transactionId })
        .catch(() => { /* StoreKit keeps the transaction available for the next idempotent attempt. */ });
      return credit;
    })();
    this.processing.set(key, request);
    try {
      return await request;
    } finally {
      if (this.processing.get(key) === request) this.processing.delete(key);
    }
  }
}
