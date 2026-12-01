import { Capacitor, CapacitorHttp } from '@capacitor/core';
import { bundledApiBaseUrl, configuredApiBaseUrl } from './api-configuration';
import type {
  AiKind, AiResult, AiTier, CloudRecord, CoachMode, Mutation, MutationResult, PlanTemplate, PurchaseCatalogItem, PurchaseCredit,
  RecordKind, Session, SmsChallenge, Wallet, WechatOrder, WechatPayment,
} from './types';
import { recordKinds } from './types';

export class ApiError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status = 0,
    public readonly retryable = false,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export function invalidResponse(): ApiError {
  return new ApiError('INVALID_RESPONSE', '服务返回的数据格式有误，请稍后重试。', 0, true);
}

export interface RequestSession {
  session: Session;
  signal: AbortSignal;
}

interface TransportOptions {
  method?: 'GET' | 'POST';
  body?: object;
  auth?: RequestSession;
  timeoutMs?: number;
  trackReachability?: boolean;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function readJson(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function requestError(status: number, body: unknown): ApiError {
  const code = isObject(body) && typeof body.code === 'string' ? body.code : `HTTP_${status}`;
  const message = isObject(body) && typeof body.message === 'string' ? body.message :
    (status === 401 ? '登录已过期，请重新登录。' : '暂时无法完成请求，请稍后重试。');
  const retryable = isObject(body) && typeof body.retryable === 'boolean' ? body.retryable :
    [408, 425, 429].includes(status) || status >= 500;
  return new ApiError(code, message, status, retryable);
}

function decodeWallet(value: unknown): Wallet {
  if (!isObject(value) || typeof value.giftCny !== 'number' || !Number.isFinite(value.giftCny) ||
    typeof value.paidCny !== 'number' || !Number.isFinite(value.paidCny) ||
    typeof value.autoPaidMeals !== 'boolean') throw invalidResponse();
  return { giftCny: value.giftCny, paidCny: value.paidCny, autoPaidMeals: value.autoPaidMeals };
}

function decodeRecord(value: unknown): CloudRecord {
  if (!isObject(value) || !recordKinds.includes(value.kind as RecordKind) ||
    typeof value.id !== 'string' || typeof value.version !== 'number' ||
    !Number.isInteger(value.version) || value.version < 0 || typeof value.deleted !== 'boolean' ||
    (!isObject(value.data) && !(value.deleted && value.data === null))) throw invalidResponse();
  return {
    kind: value.kind as RecordKind,
    id: value.id,
    version: value.version,
    deleted: value.deleted,
    data: value.data as object | null,
  };
}

function decodeWechatOrder(value: unknown): WechatOrder {
  if (!isObject(value) || typeof value.orderId !== 'string' || !value.orderId ||
    (value.status !== 'pending' && value.status !== 'paid' && value.status !== 'closed') ||
    typeof value.priceCny !== 'number' || !Number.isFinite(value.priceCny) || value.priceCny <= 0 ||
    typeof value.creditedCny !== 'number' || !Number.isFinite(value.creditedCny) || value.creditedCny <= 0) {
    throw invalidResponse();
  }
  const order: WechatOrder = {
    orderId: value.orderId, status: value.status, priceCny: value.priceCny, creditedCny: value.creditedCny,
  };
  if (value.wallet !== undefined) order.wallet = decodeWallet(value.wallet);
  if (value.payment !== undefined) {
    const payment = value.payment;
    const fields = ['appId', 'partnerId', 'prepayId', 'packageValue', 'nonceStr', 'timeStamp', 'sign'] as const;
    if (!isObject(payment) || !fields.every((field) => typeof payment[field] === 'string' && payment[field])) {
      throw invalidResponse();
    }
    order.payment = Object.fromEntries(fields.map((field) => [field, payment[field]])) as unknown as WechatPayment;
  }
  return order;
}

export class FitnessApi {
  private readonly endpoint: string;
  private readonly reachabilityListeners = new Set<(reachable: boolean) => void>();
  private requestId = 0;
  private lastReachabilityId = 0;

  constructor(endpoint = bundledApiBaseUrl()) {
    this.endpoint = configuredApiBaseUrl(endpoint) || '/api/v1';
  }

  observeReachability(listener: (reachable: boolean) => void): () => void {
    this.reachabilityListeners.add(listener);
    return () => this.reachabilityListeners.delete(listener);
  }

  private reportReachability(id: number, reachable: boolean): void {
    if (id < this.lastReachabilityId) return;
    this.lastReachabilityId = id;
    for (const listener of this.reachabilityListeners) listener(reachable);
  }

  private networkError(id: number, trackReachability: boolean): ApiError {
    if (trackReachability) this.reportReachability(id, false);
    return new ApiError('NETWORK_ERROR', '连接服务失败。恢复网络后会重试已保存的记录。', 0, true);
  }

  private async request(path: string, options: TransportOptions = {}): Promise<unknown> {
    const url = `${this.endpoint}${path}`;
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (options.body) headers['Content-Type'] = 'application/json';
    if (options.auth) headers.Authorization = `Bearer ${options.auth.session.token}`;
    if (options.auth?.signal.aborted) throw new ApiError('SESSION_CHANGED', '当前登录账号已变更。');

    const requestId = ++this.requestId;
    const trackReachability = options.trackReachability !== false;
    const timeoutMs = options.timeoutMs ?? 20_000;
    const method = options.method ?? 'GET';
    let status: number;
    let body: unknown;

    try {
      if (Capacitor.isNativePlatform()) {
        if (!/^https?:\/\//i.test(url)) {
          throw new ApiError('API_NOT_CONFIGURED', '此安装包尚未配置服务地址，请使用已配置的版本。');
        }
        const response = await CapacitorHttp.request({
          url, method, headers, data: options.body, responseType: 'json',
          connectTimeout: 10_000, readTimeout: timeoutMs, disableRedirects: true,
        });
        status = response.status;
        body = readJson(response.data);
      } else {
        const controller = new AbortController();
        const abort = () => controller.abort();
        const timeout = globalThis.setTimeout(abort, timeoutMs);
        options.auth?.signal.addEventListener('abort', abort, { once: true });
        try {
          const response = await fetch(url, {
            method, headers, body: options.body ? JSON.stringify(options.body) : undefined,
            cache: 'no-store', redirect: 'error', signal: controller.signal,
          });
          status = response.status;
          body = readJson(await response.text());
        } finally {
          globalThis.clearTimeout(timeout);
          options.auth?.signal.removeEventListener('abort', abort);
        }
      }
    } catch (error) {
      if (error instanceof ApiError) throw error;
      if (options.auth?.signal.aborted) throw new ApiError('SESSION_CHANGED', '当前登录账号已变更。');
      throw this.networkError(requestId, trackReachability);
    }

    if (options.auth?.signal.aborted) throw new ApiError('SESSION_CHANGED', '当前登录账号已变更。');
    if (status === 0) throw this.networkError(requestId, trackReachability);
    if (trackReachability) this.reportReachability(requestId, true);
    if (status < 200 || status >= 300) throw requestError(status, body);
    return body;
  }

  async getCoachMode(): Promise<CoachMode | null> {
    const result = await this.request('/health', { timeoutMs: 5_000, trackReachability: false });
    if (!isObject(result) || result.status !== 'ok') return null;
    if (result.coachMode === 'fixed' || result.coachMode === 'live' || result.coachMode === 'unavailable') {
      return result.coachMode;
    }
    if (result.liveModelQa === true) return 'live';
    if (result.testMode === true) return 'fixed';
    return null;
  }

  async requestSms(phone: string): Promise<SmsChallenge> {
    const result = await this.request('/auth/sms', { method: 'POST', body: { phone } });
    if (!isObject(result) || typeof result.requestId !== 'string' || typeof result.expiresIn !== 'number') {
      throw invalidResponse();
    }
    return {
      requestId: result.requestId,
      expiresIn: result.expiresIn,
      ...(typeof result.devCode === 'string' ? { devCode: result.devCode } : {}),
    };
  }

  async verifySms(phone: string, requestId: string, code: string): Promise<Session> {
    const result = await this.request('/auth/verify', { method: 'POST', body: { phone, requestId, code } });
    if (!isObject(result) || typeof result.token !== 'string' || !result.token ||
      typeof result.userId !== 'string' || !result.userId || typeof result.phone !== 'string') {
      throw invalidResponse();
    }
    return { token: result.token, userId: result.userId, phone: result.phone };
  }

  async logout(session: Session): Promise<void> {
    await this.request('/auth/logout', {
      method: 'POST', auth: { session, signal: new AbortController().signal }, timeoutMs: 8_000,
    });
  }

  async records(auth: RequestSession): Promise<CloudRecord[]> {
    const result = await this.request('/records', { auth });
    if (!isObject(result) || !Array.isArray(result.records)) throw invalidResponse();
    return result.records.map(decodeRecord);
  }

  async sync(auth: RequestSession, mutations: Mutation[]): Promise<MutationResult[]> {
    const result = await this.request('/sync', { method: 'POST', auth, body: { mutations } });
    if (!isObject(result) || !Array.isArray(result.results) || result.results.length !== mutations.length) {
      throw invalidResponse();
    }
    const sent = new Map(mutations.map((item) => [item.operationId, item]));
    return result.results.map((item: unknown) => {
      if (!isObject(item) || typeof item.operationId !== 'string' ||
        (item.status !== 'applied' && item.status !== 'conflict')) throw invalidResponse();
      const mutation = sent.get(item.operationId);
      const record = decodeRecord(item.record);
      if (!mutation || record.id !== mutation.id || record.kind !== mutation.kind) throw invalidResponse();
      sent.delete(item.operationId);
      return { operationId: item.operationId, status: item.status, record };
    });
  }

  async createShare(auth: RequestSession, planId: string): Promise<string> {
    const result = await this.request('/shares', { method: 'POST', auth, body: { planId } });
    if (!isObject(result) || typeof result.code !== 'string') throw invalidResponse();
    return result.code;
  }

  async previewShare(auth: RequestSession, code: string): Promise<PlanTemplate> {
    const result = await this.request(`/shares/${encodeURIComponent(code)}`, { auth });
    if (!isObject(result) || !isObject(result.template) || typeof result.template.name !== 'string' ||
      !Array.isArray(result.template.days)) throw invalidResponse();
    return { name: result.template.name, days: result.template.days };
  }

  async wallet(auth: RequestSession): Promise<Wallet> {
    return decodeWallet(await this.request('/wallet', { auth }));
  }

  async walletPreferences(auth: RequestSession, autoPaidMeals: boolean): Promise<Wallet> {
    return decodeWallet(await this.request('/wallet/preferences', { method: 'POST', auth, body: { autoPaidMeals } }));
  }

  async purchaseCatalog(auth: RequestSession): Promise<PurchaseCatalogItem[]> {
    const result = await this.request('/wallet/products', { auth });
    if (!isObject(result) || !Array.isArray(result.products)) throw invalidResponse();
    const products: PurchaseCatalogItem[] = [];
    for (const product of result.products) {
      if (!isObject(product) || (product.platform !== 'ios' && product.platform !== 'android')) continue;
      if (typeof product.productId !== 'string' || !product.productId || typeof product.creditedCny !== 'number' ||
        !Number.isFinite(product.creditedCny) || product.creditedCny <= 0) throw invalidResponse();
      const common = { productId: product.productId, creditedCny: product.creditedCny };
      if (product.platform === 'ios') products.push({ ...common, platform: 'ios' });
      else {
        if (typeof product.title !== 'string' || typeof product.priceCny !== 'number' ||
          !Number.isFinite(product.priceCny) || product.priceCny <= 0) throw invalidResponse();
        products.push({ ...common, platform: 'android', title: product.title, priceCny: product.priceCny });
      }
    }
    return products;
  }

  async verifyPurchase(auth: RequestSession, signedTransaction: string): Promise<PurchaseCredit> {
    const result = await this.request('/wallet/purchases', {
      auth, method: 'POST', body: { platform: 'ios', signedTransaction },
    });
    if (!isObject(result) || typeof result.transactionId !== 'string' || typeof result.creditedCny !== 'number' ||
      !Number.isFinite(result.creditedCny) || result.creditedCny <= 0) throw invalidResponse();
    return { transactionId: result.transactionId, creditedCny: result.creditedCny, wallet: decodeWallet(result.wallet) };
  }

  async createWechatOrder(auth: RequestSession, productId: string, requestId: string): Promise<WechatOrder> {
    return decodeWechatOrder(await this.request('/wallet/wechat/orders', {
      auth, method: 'POST', body: { productId, requestId },
    }));
  }

  async wechatOrder(auth: RequestSession, orderId: string): Promise<WechatOrder> {
    const order = decodeWechatOrder(await this.request(`/wallet/wechat/orders/${encodeURIComponent(orderId)}`, { auth }));
    if (order.orderId !== orderId) throw invalidResponse();
    return order;
  }

  async runAI<T>(auth: RequestSession, taskId: string, kind: AiKind, tier: AiTier, input: object): Promise<AiResult<T>> {
    const result = await this.request('/ai/tasks', {
      method: 'POST', auth, body: { taskId, kind, tier, input }, timeoutMs: 90_000,
    });
    if (!isObject(result) || !isObject(result.output) || typeof result.costCny !== 'number' ||
      !Number.isFinite(result.costCny)) throw invalidResponse();
    return { output: result.output as T, costCny: result.costCny, wallet: decodeWallet(result.wallet) };
  }
}
