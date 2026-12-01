import { App } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import type { PluginListenerHandle } from '@capacitor/core';
import { Network } from '@capacitor/network';
import { reactive, shallowReadonly } from 'vue';
import { nativePurchasesAvailable, PurchaseService } from '../platform/purchases';
import { nativeWechatAvailable, WechatPayments } from '../platform/wechat-payments';
import type { WechatResult } from '../platform/wechat-payments';
import { AccountStore, emptyView, SessionChanged } from '../storage/account-store';
import type { AccountView } from '../storage/account-store';
import { ApiError, FitnessApi, invalidResponse } from './api';
import type { RequestSession } from './api';
import { newId } from './ids';
import { notifications } from './notifications';
import type {
  AiKind, AiResult, AiTier, CoachMode, MealEstimate, MealInput, MealRanges, PlanTemplate, PurchaseOutcome, PurchaseProduct, RecordChange,
  RecordEnvelope, RecordKind, Session, SmsChallenge, Wallet,
} from './types';

export { newId } from './ids';

interface ClientState extends AccountView {
  session: Session | null;
  wallet: Wallet | null;
  ready: boolean;
  online: boolean;
  coachMode: CoachMode | null;
  syncing: boolean;
  syncError: string | null;
  purchaseAvailable: boolean;
  purchasePlatform: 'ios' | 'android' | null;
  purchaseOutcome: PurchaseOutcome | null;
  purchaseError: string | null;
}

interface SessionScope extends RequestSession {
  controller: AbortController;
}

interface ClientOptions {
  api?: FitnessApi;
  store?: AccountStore;
  background?: boolean;
  online?: () => boolean;
  native?: boolean;
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : '操作未完成，请稍后重试。';
}

function expired(error: unknown): boolean {
  return error instanceof ApiError && error.status === 401;
}

function quotaExceeded(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 402 || error.code === 'INSUFFICIENT_FUNDS');
}

function consentRequired(): ApiError {
  return new ApiError('AI_CONSENT_REQUIRED', '请先在「我的」开启云端 AI 授权，并同步授权状态。', 403);
}

function decodeMealEstimate(output: MealEstimate): MealEstimate {
  const nutrients: Array<keyof MealRanges> = ['kcal', 'protein', 'carbs', 'fat'];
  const validRanges = nutrients.every((key) => {
    const range = output.ranges?.[key];
    return Array.isArray(range) && range.length === 2 && range.every(Number.isFinite) &&
      range[0] >= 0 && range[1] >= range[0];
  });
  if (!validRanges || !Array.isArray(output.questions) || !Array.isArray(output.assumptions) ||
    !output.questions.every((q) => q && typeof q.id === 'string' && typeof q.prompt === 'string' &&
      Array.isArray(q.options) && q.options.every((option) => typeof option === 'string')) ||
    !output.assumptions.every((assumption) => typeof assumption === 'string')) throw invalidResponse();
  return { ranges: output.ranges, questions: output.questions, assumptions: output.assumptions };
}

export function createClient(options: ClientOptions = {}) {
  const api = options.api ?? new FitnessApi();
  const store = options.store ?? new AccountStore();
  const purchases = nativePurchasesAvailable ? new PurchaseService(api) : undefined;
  const wechat = nativeWechatAvailable ? new WechatPayments(api, store) : undefined;
  const purchasePlatform = purchases ? 'ios' : wechat ? 'android' : null;
  const background = options.background ?? typeof window !== 'undefined';
  const native = options.native ?? Capacitor.isNativePlatform();
  const online = options.online ?? (() => typeof navigator === 'undefined' || navigator.onLine !== false);
  const state = reactive<ClientState>({
    ...emptyView(), session: null, wallet: null, ready: false, online: online(), coachMode: null, syncing: false, syncError: null,
    purchaseAvailable: purchasePlatform !== null, purchasePlatform, purchaseOutcome: null, purchaseError: null,
  });

  let active: SessionScope | undefined;
  let initialization: Promise<void> | undefined;
  let scheduled: ReturnType<typeof setTimeout> | undefined;
  let scheduledAt = 0;
  let running: { scope: SessionScope; promise: Promise<void> } | undefined;
  let revoking: Promise<void> | undefined;
  let repeatSync = false;
  let retryAfter = 2_000;
  let retryAt = 0;
  let channel: BroadcastChannel | undefined;
  let disposed = false;
  let suspended = false;
  let walletRequest = 0;
  let buying = false;
  let wechatChecks = 0;
  let checkingPurchases: { scope: SessionScope; request: Promise<void> } | undefined;
  let checkingCoachMode: Promise<void> | undefined;
  let coachModeChecked = false;
  const lifecycleListeners: PluginListenerHandle[] = [];
  const stopObservingReachability = native ? api.observeReachability((reachable) => {
    if (disposed) return;
    state.online = reachable;
    if (!reachable) {
      state.coachMode = null;
      coachModeChecked = false;
    }
  }) : undefined;

  function canContactApi(): boolean {
    // Android's connectivity status can lack INTERNET validation on a working local network.
    return native || state.online;
  }

  function cancelWake(): void {
    if (scheduled !== undefined) clearTimeout(scheduled);
    scheduled = undefined;
    scheduledAt = 0;
  }

  function schedule(delay = 250): void {
    if (!background || disposed || suspended || !canContactApi() || !active) return;
    const now = Date.now();
    const at = Math.max(now + delay, retryAt);
    if (scheduled !== undefined && scheduledAt >= retryAt && scheduledAt <= at) return;
    cancelWake();
    scheduledAt = at;
    scheduled = setTimeout(() => {
      cancelWake();
      void sync();
    }, at - now);
  }

  function current(scope: SessionScope): boolean {
    return active === scope && !scope.signal.aborted && !disposed;
  }

  async function publish(scope: SessionScope): Promise<void> {
    if (!current(scope)) return;
    const view = await store.view(scope.session);
    if (current(scope)) Object.assign(state, view);
  }

  async function installSession(session: Session | undefined): Promise<void> {
    active?.controller.abort();
    cancelWake();
    retryAfter = 2_000;
    retryAt = 0;
    repeatSync = false;
    wechatChecks = 0;
    walletRequest += 1;
    Object.assign(state, emptyView(), {
      session: null, wallet: null, syncing: false, syncError: null, purchaseError: null, purchaseOutcome: null,
    });

    if (!session) {
      active = undefined;
      if (background) await notifications.bindAccount(null);
      return;
    }

    const controller = new AbortController();
    const scope = { session, controller, signal: controller.signal };
    active = scope;
    const view = await store.view(session);
    if (!current(scope)) return;
    Object.assign(state, view, { session });
    if (background) await notifications.bindAccount(session.userId);
  }

  async function restoreSession(): Promise<void> {
    const session = await store.session();
    if (session?.token !== active?.session.token) await installSession(session);
    else if (active) await publish(active);
  }

  async function updateSession(session: Session | undefined, revoke: boolean, expected: Session | undefined): Promise<void> {
    if (!(await store.setSession(expected, session, revoke))) {
      await restoreSession();
      throw new SessionChanged();
    }
    channel?.postMessage('session');
    await installSession(session);
  }

  async function expire(scope: SessionScope): Promise<void> {
    if (!current(scope)) return;
    try {
      await updateSession(undefined, false, scope.session);
    } catch (error) {
      if (!(error instanceof SessionChanged)) throw error;
    }
  }

  function refreshCoachMode(): void {
    if (!background || !active || checkingCoachMode) return;
    checkingCoachMode = api.getCoachMode().then((mode) => {
      if (disposed || !state.online) return;
      state.coachMode = mode;
      coachModeChecked = true;
    }).catch(() => {
      if (!disposed) state.coachMode = null;
      coachModeChecked = false;
    }).finally(() => { checkingCoachMode = undefined; });
  }

  function wake(): void {
    if (disposed || suspended || !canContactApi()) return;
    refreshCoachMode();
    if (background) void drainRevocations();
    if (running?.scope === active && active) repeatSync = true;
    else schedule(0);
  }

  function setOnline(connected: boolean): void {
    state.online = connected;
    if (!connected) {
      state.coachMode = null;
      coachModeChecked = false;
      cancelWake();
    }
    else wake();
  }

  const onOnline = () => setOnline(true);
  const onOffline = () => setOnline(false);
  const onVisibility = () => { if (document.visibilityState === 'visible') wake(); };

  function handleBroadcast(event: MessageEvent): void {
    if (event.data === 'session' || event.data === active?.session.userId) {
      void restoreSession().then(() => {
        if (event.data === 'session') wake();
      }).catch((error) => { if (!disposed) state.syncError = message(error); });
    }
  }

  async function initialize(): Promise<void> {
    if (disposed) throw new Error('客户端已关闭。');
    initialization ??= (async () => {
      const session = await store.session();
      await installSession(session);
      state.ready = true;

      if (background) {
        if (typeof window !== 'undefined') {
          if (!native) {
            window.addEventListener('online', onOnline);
            window.addEventListener('offline', onOffline);
          }
          document.addEventListener('visibilitychange', onVisibility);
          if (typeof BroadcastChannel !== 'undefined') {
            channel = new BroadcastChannel('fitness-coach-account-v1');
            channel.addEventListener('message', handleBroadcast);
          }
        }
        if (Capacitor.isNativePlatform()) {
          void attachNativeLifecycle();
        }
        wake();
      }
    })().catch((error) => {
      initialization = undefined;
      state.syncError = message(error);
      throw error;
    });
    return initialization;
  }

  async function attachNativeLifecycle(): Promise<void> {
    const listeners = [
      Network.addListener('networkStatusChange', wake),
      App.addListener('appStateChange', ({ isActive }) => {
        suspended = !isActive;
        if (isActive) {
          void notifications.refresh();
          wake();
        } else {
          cancelWake();
        }
      }),
    ];
    if (purchases) listeners.push(purchases.observe(({ userId }) => {
      if (active?.session.userId === userId) wake();
    }));
    if (wechat) listeners.push(wechat.observe(() => {
      wechatChecks = 3;
      wake();
    }));
    const results = await Promise.allSettled(listeners);
    for (const result of results) {
      if (result.status !== 'fulfilled') continue;
      if (disposed) await result.value.remove();
      else lifecycleListeners.push(result.value);
    }
  }

  async function requireActive(): Promise<SessionScope> {
    const previous = active;
    await initialize();
    if (previous && active !== previous) throw new SessionChanged();
    if (!active || !state.session) throw new ApiError('AUTH_REQUIRED', '请先登录。', 401);
    return active;
  }

  async function drainRevocations(): Promise<void> {
    if (!canContactApi() || disposed) return;
    revoking ??= (async () => {
      for (const session of await store.revocations()) {
        if (!canContactApi() || disposed) return;
        try {
          await api.logout(session);
        } catch (error) {
          if (error instanceof ApiError && error.code === 'NETWORK_ERROR') return;
          if (!expired(error)) continue;
        }
        await store.removeRevocation(session.token);
      }
    })().catch(() => { /* The persisted revocation can be sent again on the next app wake. */ })
      .finally(() => { revoking = undefined; });
    return revoking;
  }

  async function requestSms(phone: string): Promise<SmsChallenge> {
    return api.requestSms(phone);
  }

  async function verifySms(phone: string, requestId: string, code: string): Promise<Session> {
    await initialize();
    const previous = active?.session;
    const session = await api.verifySms(phone, requestId, code);
    await updateSession(session, Boolean(previous), previous);
    wake();
    return session;
  }

  async function signOut(): Promise<void> {
    await initialize();
    await updateSession(undefined, true, active?.session);
    if (canContactApi()) void drainRevocations();
  }

  async function commit(write: (scope: SessionScope) => Promise<void>): Promise<void> {
    const scope = await requireActive();
    await write(scope);
    await publish(scope);
    if (current(scope)) {
      channel?.postMessage(scope.session.userId);
      if (running?.scope === scope) repeatSync = true;
      else schedule();
    }
  }

  async function flushRecords(scope: SessionScope): Promise<void> {
    while (current(scope) && canContactApi()) {
      const mutations = await store.claim(scope.session);
      if (!mutations.length || !current(scope)) return;
      const results = await api.sync(scope, mutations);
      await store.acknowledge(scope.session, results);
      await publish(scope);
    }
  }

  async function withAuth<T>(fn: (scope: SessionScope) => Promise<T>, requireNetwork = true): Promise<T> {
    const scope = await requireActive();
    if (requireNetwork && !canContactApi()) throw new ApiError('OFFLINE', '此操作需要联网，请连接网络后重试。', 0, true);
    try {
      const result = await fn(scope);
      if (!current(scope)) throw new SessionChanged();
      return result;
    } catch (error) {
      if (expired(error)) await expire(scope);
      throw error;
    }
  }

  async function updateWallet(scope: SessionScope, fn: () => Promise<Wallet>): Promise<Wallet> {
    const request = ++walletRequest;
    const wallet = await fn();
    if (current(scope) && request === walletRequest) state.wallet = wallet;
    return wallet;
  }

  function publishPurchase(scope: SessionScope, result: WechatResult): void {
    if (!current(scope)) return;
    if (result.wallet) {
      walletRequest += 1;
      state.wallet = result.wallet;
    }
    state.purchaseError = null;
    state.purchaseOutcome = result.outcome;
  }

  async function recoverPurchases(scope: SessionScope): Promise<void> {
    if ((!purchases && !wechat) || !current(scope)) return;
    if (checkingPurchases?.scope === scope) return checkingPurchases.request;
    const request = (async () => {
      if (wechat) {
        const pending = await wechat.recover(scope, (result) => publishPurchase(scope, result));
        if (current(scope) && pending && wechatChecks > 0) {
          wechatChecks -= 1;
          schedule(7_000);
        }
        return;
      }
      if (!purchases) return;
      let failure: unknown;
      for (const receipt of await purchases.outstanding(scope)) {
        try {
          const credit = await purchases.settle(scope, receipt);
          publishPurchase(scope, { outcome: { status: 'credited', creditedCny: credit.creditedCny }, wallet: credit.wallet });
        } catch (error) {
          if (!current(scope) || expired(error) || (error instanceof ApiError && error.retryable)) throw error;
          failure = error;
        }
      }
      if (failure) throw failure;
    })();
    checkingPurchases = { scope, request };
    try {
      await request;
      if (current(scope)) state.purchaseError = null;
    } catch (error) {
      if (current(scope)) state.purchaseError = message(error);
      throw error;
    } finally {
      if (checkingPurchases?.request === request) checkingPurchases = undefined;
    }
  }

  function listPurchaseProducts(): Promise<PurchaseProduct[]> {
    const service = purchases ?? wechat;
    return service ? withAuth((scope) => service.products(scope)) : Promise.resolve([]);
  }

  function retryPurchases(): Promise<void> {
    if (!purchases && !wechat) return Promise.resolve();
    if (wechat) wechatChecks = 3;
    return withAuth(recoverPurchases);
  }

  async function purchase(productId: string): Promise<PurchaseOutcome> {
    if (!purchases && !wechat) throw new ApiError('PURCHASE_NOT_CONFIGURED', '此设备当前没有可用的充值渠道。');
    if (buying) throw new ApiError('PURCHASE_IN_PROGRESS', '已有一笔购买正在进行。');
    buying = true;
    try {
      return await withAuth(async (scope) => {
        if (wechat) {
          const result = await wechat.purchase(scope, productId);
          publishPurchase(scope, result);
          if (result.outcome.status === 'pending') wechatChecks = 3;
          schedule(result.outcome.status === 'pending' ? 7_000 : 0);
          return result.outcome;
        }
        if (!purchases) throw new ApiError('PURCHASE_NOT_CONFIGURED', '此设备当前没有可用的充值渠道。');
        const result = await purchases.open(scope, productId);
        if (result.status !== 'approved') {
          publishPurchase(scope, { outcome: result });
          return result;
        }
        try {
          if (!current(scope)) throw new SessionChanged();
          const credit = await purchases.settle(scope, result.receipt);
          const outcome = { status: 'credited', creditedCny: credit.creditedCny } as const;
          publishPurchase(scope, { outcome, wallet: credit.wallet });
          if (current(scope)) {
            if (running?.scope === scope) repeatSync = true;
            else schedule(0);
          }
          return outcome;
        } catch (error) {
          if (current(scope)) {
            state.purchaseError = '购买已由 App Store 处理，订单等待服务端确认。';
            if (expired(error)) await expire(scope);
            else schedule(2_000);
          }
          return { status: 'pending' };
        }
      });
    } finally {
      buying = false;
    }
  }

  async function executeAI<T>(scope: SessionScope, kind: AiKind, tier: AiTier, input: object, taskId: string): Promise<AiResult<T>> {
    if (!(await store.hasAiConsent(scope.session, true))) throw consentRequired();
    const request = ++walletRequest;
    const result = await api.runAI<T>(scope, taskId, kind, tier, input);
    if (!current(scope)) throw new SessionChanged();
    if (request === walletRequest) state.wallet = result.wallet;
    return result;
  }

  async function flushMeals(scope: SessionScope, wallet: Wallet): Promise<void> {
    if (!(await store.hasAiConsent(scope.session, true))) return;
    for (const queued of await store.mealTasks(scope.session)) {
      if (!current(scope) || !canContactApi()) return;
      const task = await store.mealTask(scope.session, queued.id);
      if (!task || task.taskId !== queued.taskId) continue;
      if (task.status === 'quota' && wallet.giftCny === 0 && !(wallet.autoPaidMeals && wallet.paidCny > 0)) continue;
      const { id: mealId, revision, mealType, rows, answers, taskId } = task;
      try {
        const result = await executeAI<MealEstimate>(scope, 'meal', 'basic',
          { mealId, revision, mealType, rows, ...(answers ? { answers } : {}) }, taskId);
        wallet = result.wallet;
        const estimate = decodeMealEstimate(result.output);
        await store.finishMeal(scope.session, task, {
          status: estimate.questions.length ? 'needs_answers' : 'estimated', estimate,
        });
      } catch (error) {
        if (error instanceof ApiError && error.code === 'AI_CONSENT_REQUIRED') return;
        if (expired(error) || error instanceof SessionChanged ||
          (error instanceof ApiError && error.retryable)) throw error;
        await store.finishMeal(scope.session, task, { status: quotaExceeded(error) ? 'quota' : 'error', error: message(error) });
      }
      await publish(scope);
    }
  }

  async function syncAccount(scope: SessionScope): Promise<void> {
    state.syncing = true;
    state.syncError = null;
    repeatSync = false;
    let failed = false;
    let retryable = false;
    try {
      const records = await api.records(scope);
      if (!coachModeChecked) refreshCoachMode();
      await store.merge(scope.session, records);
      await publish(scope);
      await flushRecords(scope);
      try {
        await recoverPurchases(scope);
      } catch (error) {
        if (expired(error)) throw error;
        if (error instanceof ApiError && error.retryable) schedule(10_000);
      }
      const wallet = await updateWallet(scope, () => api.wallet(scope));
      await flushMeals(scope, wallet);
      await flushRecords(scope);
      retryAfter = 2_000;
      retryAt = 0;
      if (current(scope)) channel?.postMessage(scope.session.userId);
    } catch (error) {
      if (!current(scope)) return;
      if (expired(error)) {
        await expire(scope);
        return;
      }
      if (error instanceof SessionChanged) {
        await restoreSession();
        return;
      }
      failed = true;
      retryable = error instanceof ApiError && error.retryable;
      state.syncError = message(error);
    } finally {
      if (current(scope)) {
        state.syncing = false;
        if (failed && retryable) {
          retryAt = Date.now() + retryAfter;
          schedule(0);
          retryAfter = Math.min(retryAfter * 2, 60_000);
        } else if (repeatSync) {
          schedule();
        }
      }
    }
  }

  async function sync(): Promise<void> {
    await initialize();
    const scope = active;
    if (!scope || !state.session || !canContactApi() || disposed) return;
    if (running?.scope === scope) return running.promise;
    cancelWake();
    const request = syncAccount(scope);
    running = { scope, promise: request };
    try {
      await request;
    } finally {
      if (running?.promise === request) running = undefined;
    }
  }

  function list<T = object>(kind: RecordKind): RecordEnvelope<T>[] {
    return state.records[kind] as RecordEnvelope<T>[];
  }

  async function dispose(): Promise<void> {
    disposed = true;
    cancelWake();
    active?.controller.abort();
    active = undefined;
    stopObservingReachability?.();
    channel?.close();
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      document.removeEventListener('visibilitychange', onVisibility);
    }
    await Promise.allSettled(lifecycleListeners.map((listener) => listener.remove()));
    await store.close();
  }

  return {
    state: shallowReadonly(state), initialize, requestSms, verifySms, signOut, sync, dispose, list,
    listPurchaseProducts, purchase, retryPurchases,
    get<T = object>(kind: RecordKind, id: string): RecordEnvelope<T> | undefined {
      return list<T>(kind).find((item) => item.id === id);
    },
    save(kind: RecordKind, id: string, data: object): Promise<void> {
      return commit(({ session }) => store.save(session, [{ kind, id, data }]));
    },
    saveMany(changes: readonly RecordChange[]): Promise<void> {
      return commit(({ session }) => store.save(session, changes));
    },
    remove(kind: RecordKind, id: string): Promise<void> {
      return commit(({ session }) => store.remove(session, kind, id));
    },
    resolveConflict(kind: RecordKind, id: string, choice: 'local' | 'remote'): Promise<void> {
      return commit(({ session }) => store.resolve(session, kind, id, choice));
    },
    saveMeal(id: string, input: MealInput): Promise<void> {
      return commit(({ session }) => store.saveMeal(session, id, input));
    },
    answerMeal(id: string, answers: Record<string, string>): Promise<void> {
      return commit(({ session }) => store.answerMeal(session, id, answers));
    },
    retryMeal(id: string): Promise<void> {
      return commit(({ session }) => store.retryMeal(session, id));
    },
    async createShare(planId: string): Promise<string> {
      return withAuth(async (scope) => {
        await flushRecords(scope);
        if (!(await store.canShare(scope.session, planId))) {
          throw new ApiError('PLAN_NOT_SYNCED', '请先同步当前训练计划并处理冲突，再生成分享码。');
        }
        return api.createShare(scope, planId);
      });
    },
    previewShare(code: string): Promise<PlanTemplate> {
      return withAuth((scope) => api.previewShare(scope, code.trim()));
    },
    refreshWallet(): Promise<Wallet> {
      return withAuth((scope) => updateWallet(scope, () => api.wallet(scope)));
    },
    async setAutoPaidMeals(autoPaidMeals: boolean): Promise<Wallet> {
      const result = await withAuth((scope) => updateWallet(scope, () => api.walletPreferences(scope, autoPaidMeals)));
      if (autoPaidMeals) {
        if (running?.scope === active) repeatSync = true;
        else schedule(0);
      }
      return result;
    },
    runAI<T = object>(kind: AiKind, tier: AiTier, input: object, taskId = newId()): Promise<AiResult<T>> {
      return withAuth(async (scope) => {
        if (!(await store.hasAiConsent(scope.session, false))) throw consentRequired();
        await flushRecords(scope);
        return executeAI<T>(scope, kind, tier, input, taskId);
      });
    },
  };
}

export const client = createClient();
