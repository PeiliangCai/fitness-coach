import { App } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import type { PluginListenerHandle } from '@capacitor/core';
import { Network } from '@capacitor/network';
import type { ConnectionStatus } from '@capacitor/network';
import { reactive, shallowReadonly } from 'vue';
import { legacyTrainingPreferences, mirrorTrainingPreferences } from '../features/training/trainingPreferences';
import type { TrainingPreference, TrainingPreferences } from '../features/training/trainingPreferences';
import type { WorkoutPreparation } from '../features/training/workout';
import { nativePurchasesAvailable, PurchaseService } from '../platform/purchases';
import { nativeWechatAvailable, WechatPayments } from '../platform/wechat-payments';
import type { WechatResult } from '../platform/wechat-payments';
import { AccountStore, emptyView, RecordChanged, SessionChanged } from '../storage/account-store';
import type { AccountView, MealTask } from '../storage/account-store';
import { FeedbackStore } from '../storage/feedback-store';
import { resetTrainingMealCache } from '../storage/training-meal-cache';
import { aiFailure, aiFailureText } from './aiFeedback';
import { ApiError, FitnessApi, invalidResponse } from './api';
import type { RequestSession } from './api';
import type { FeedbackReport } from './feedback';
import { newId } from './ids';
import { notifications } from './notifications';
import { TrainingMealReset } from './training-meal-reset';
import type {
  AiKind, AiResult, AiTier, AuthIntent, CoachMode, MealConfirmation, MealDetailAnswer, MealEstimate, MealInput, MealRanges, PlanTemplate, PurchaseOutcome, PurchaseProduct, RecordChange,
  RecordEnvelope, RecordKind, Session, SmsChallenge, Wallet,
} from './types';

export { newId } from './ids';

interface ClientState extends AccountView {
  session: Session | null;
  trainingPreferences: TrainingPreferences;
  wallet: Wallet | null;
  ready: boolean;
  online: boolean;
  serviceStatus: 'checking' | 'available' | 'unavailable';
  checkingConnection: boolean;
  coachMode: CoachMode | null;
  synced: boolean;
  syncing: boolean;
  writing: boolean;
  syncError: string | null;
  purchaseAvailable: boolean;
  purchasePlatform: 'ios' | 'android' | null;
  purchaseOutcome: PurchaseOutcome | null;
  purchaseError: string | null;
}

interface SessionScope extends RequestSession {
  controller: AbortController;
  resetSupported?: boolean;
  runSync?: boolean;
}

interface ClientOptions {
  api?: FitnessApi;
  store?: AccountStore;
  background?: boolean;
  online?: () => boolean;
  native?: boolean;
}

interface MealSaveContext {
  expectedRevision?: number;
  userId?: string;
  draftId?: string;
  resetGeneration?: number;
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

function offlineError(): ApiError {
  return new ApiError('OFFLINE', '此操作需要联网，请连接网络后重试。', 0, true);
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
  const store = options.store ?? AccountStore.forEndpoint(api.endpoint);
  const feedback = new FeedbackStore(store.storageKey('fitness-coach-feedback-v1'));
  const purchases = nativePurchasesAvailable ? new PurchaseService(api) : undefined;
  const wechat = nativeWechatAvailable ? new WechatPayments(api, store) : undefined;
  const purchasePlatform = purchases ? 'ios' : wechat ? 'android' : null;
  const background = options.background ?? typeof window !== 'undefined';
  const native = options.native ?? Capacitor.isNativePlatform();
  const online = options.online ?? (() => typeof navigator === 'undefined' || navigator.onLine !== false);
  const hasNativeLifecycle = native && Capacitor.isNativePlatform();
  const serviceConfigured = !native || /^https?:\/\//i.test(api.endpoint);
  const state = reactive<ClientState>({
    ...emptyView(), session: null, wallet: null, ready: false, online: online(),
    serviceStatus: serviceConfigured ? 'checking' : 'unavailable', checkingConnection: false, coachMode: null,
    synced: false, syncing: false, writing: false, syncError: null,
    trainingPreferences: {},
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
  let rateLimitedUntil = 0;
  let network: ConnectionStatus | undefined = native ? undefined : { connected: state.online, connectionType: 'unknown' };
  let networkReading = 0;
  let serviceCheck: { controller: AbortController; request: Promise<void> } | undefined;
  let serviceWake: ReturnType<typeof setTimeout> | undefined;
  let serviceDelay = 2_000;
  let serviceRetryAt = 0;
  let serviceChecked = false;
  let channel: BroadcastChannel | undefined;
  let disposed = false;
  let suspended = false;
  let walletRequest = 0;
  let buying = false;
  let localWrites = 0;
  let wechatChecks = 0;
  let checkingPurchases: { scope: SessionScope; request: Promise<void> } | undefined;
  let feedbackEnabled = false;
  const lifecycleListeners: PluginListenerHandle[] = [];
  const stopObservingReachability = api.observeReachability((reachable) => {
    if (disposed || !canContactApi()) return;
    const previouslyAvailable = state.serviceStatus === 'available';
    state.serviceStatus = reachable ? 'available' : 'unavailable';
    if (reachable) {
      state.online = true;
      cancelServiceWake();
      serviceDelay = 2_000;
      serviceRetryAt = 0;
      if (!previouslyAvailable) wakeSync();
    } else {
      state.coachMode = null;
      serviceChecked = false;
      cancelWake();
      scheduleServiceCheck();
    }
  });

  function foreground(): boolean {
    return !disposed && !suspended && (typeof document === 'undefined' || document.visibilityState !== 'hidden');
  }

  function canContactApi(): boolean {
    // On Android, a Wi-Fi network can reach the configured API without passing Internet validation.
    return network === undefined || network.connected || (native && network.connectionType !== 'none');
  }

  function serviceAvailable(): boolean {
    return state.serviceStatus === 'available';
  }

  function cancelWake(): void {
    if (scheduled !== undefined) clearTimeout(scheduled);
    scheduled = undefined;
    scheduledAt = 0;
  }

  function schedule(delay = 250): void {
    if (!background || !foreground() || !canContactApi() || state.serviceStatus !== 'available' || !active) return;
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
    if (!current(scope) || view.resetGeneration < state.resetGeneration) return;
    const changed = view.resetGeneration > state.resetGeneration;
    prepareLocalCache(scope, view);
    Object.assign(state, view);
    if (changed) channel?.postMessage(scope.session.userId);
  }

  function prepareLocalCache(scope: SessionScope, view: AccountView): void {
    resetTrainingMealCache(scope.session.userId, view.resetGeneration, (key) => store.storageKey(key));
  }

  async function localWrite<T>(write: () => Promise<T>): Promise<T> {
    localWrites += 1;
    state.writing = true;
    try {
      return await write();
    } finally {
      localWrites -= 1;
      state.writing = localWrites > 0;
    }
  }

  async function installSession(session: Session | undefined): Promise<void> {
    active?.controller.abort();
    active = undefined;
    api.invalidateReachability();
    cancelServiceCheck();
    cancelWake();
    retryAfter = 2_000;
    retryAt = 0;
    rateLimitedUntil = 0;
    repeatSync = false;
    wechatChecks = 0;
    walletRequest += 1;
    Object.assign(state, emptyView(), {
      session: null, trainingPreferences: {}, wallet: null, synced: false, syncing: false, syncError: null,
      purchaseError: null, purchaseOutcome: null,
    });

    if (!session) {
      if (background) await notifications.bindAccount(null);
      return;
    }

    const controller = new AbortController();
    const scope: SessionScope = { session, controller, signal: controller.signal };
    active = scope;
    const [view, saved] = await Promise.all([store.view(session), store.trainingPreferences(session)]);
    if (!current(scope)) return;
    const owner = store.storageKey(session.userId);
    const preferences = { ...legacyTrainingPreferences(owner), ...saved };
    prepareLocalCache(scope, view);
    Object.assign(state, view, { session, trainingPreferences: preferences });
    if (background) await notifications.bindAccount({
      owner, preferences,
      save: (setting, enabled, fromIntro) => setTrainingPreference(session.userId, setting, enabled, fromIntro),
    });
  }

  async function restoreSession(): Promise<void> {
    const session = await store.session();
    if (session?.token !== active?.session.token) await installSession(session);
    else if (active) await publish(active);
  }

  async function updateSession(session: Session | undefined, revoke: boolean, expected: Session | undefined): Promise<void> {
    await localWrite(async () => {
      if (!(await store.setSession(expected, session, revoke))) {
        await restoreSession();
        throw new SessionChanged();
      }
      channel?.postMessage('session');
      await installSession(session);
    });
  }

  async function expire(scope: SessionScope): Promise<void> {
    if (!current(scope)) return;
    try {
      await updateSession(undefined, false, scope.session);
      wake();
    } catch (error) {
      if (!(error instanceof SessionChanged)) throw error;
    }
  }

  function cancelServiceWake(): void {
    if (serviceWake !== undefined) clearTimeout(serviceWake);
    serviceWake = undefined;
  }

  function cancelServiceCheck(): void {
    cancelServiceWake();
    serviceCheck?.controller.abort();
    state.checkingConnection = false;
  }

  function scheduleServiceCheck(): void {
    if (!background || !serviceConfigured || !foreground() || !canContactApi() ||
        state.serviceStatus === 'available' || serviceCheck || serviceWake !== undefined) return;
    const delay = Math.min(60_000, serviceDelay * (1 + Math.random() * .2));
    serviceWake = setTimeout(() => {
      cancelServiceWake();
      void checkService();
    }, Math.max(delay, serviceRetryAt - Date.now()));
    serviceDelay = Math.min(60_000, serviceDelay * 2);
  }

  function checkService(): Promise<void> {
    if (serviceCheck) return serviceCheck.request;
    if (!serviceConfigured || !foreground() || !canContactApi()) return Promise.resolve();
    if (Date.now() < serviceRetryAt) {
      scheduleServiceCheck();
      return Promise.resolve();
    }
    cancelServiceWake();
    const controller = new AbortController();
    state.checkingConnection = true;
    const request = api.getCoachMode(controller.signal).then((mode) => {
      if (!controller.signal.aborted && state.serviceStatus === 'available') {
        state.coachMode = mode;
        serviceChecked = true;
      }
    }).catch((error) => {
      if (controller.signal.aborted || state.serviceStatus === 'available') return;
      if (error instanceof ApiError && error.retryAfterMs) serviceRetryAt = Date.now() + error.retryAfterMs;
    }).finally(() => {
      serviceCheck = undefined;
      state.checkingConnection = false;
      if (controller.signal.aborted) wake();
      else if (state.serviceStatus === 'unavailable') scheduleServiceCheck();
    });
    serviceCheck = { controller, request };
    return request;
  }

  function wakeSync(): void {
    if (!background || !foreground() || !canContactApi() || state.serviceStatus !== 'available') return;
    void drainRevocations();
    if (active && running?.scope !== active) schedule(0);
  }

  function wake(): void {
    if (!background || !foreground() || !canContactApi()) return;
    if (state.serviceStatus === 'checking') void checkService();
    else if (state.serviceStatus === 'unavailable') scheduleServiceCheck();
    else {
      if (active && !serviceChecked) void checkService();
      if (active && running?.scope === active) repeatSync = true;
      wakeSync();
    }
  }

  function setNetwork(status: ConnectionStatus): void {
    if (disposed || (network?.connected === status.connected && network.connectionType === status.connectionType)) return;
    const wasConnected = canContactApi();
    network = status;
    api.invalidateReachability();
    cancelWake();
    cancelServiceCheck();
    state.online = canContactApi();
    state.serviceStatus = serviceConfigured ? 'checking' : 'unavailable';
    state.coachMode = null;
    serviceChecked = false;
    serviceDelay = 2_000;
    if (state.online && !wasConnected) retryAt = rateLimitedUntil;
    if (state.online && active && running?.scope === active) repeatSync = true;
    wake();
  }

  const onOnline = () => setNetwork({ connected: true, connectionType: 'unknown' });
  const onOffline = () => setNetwork({ connected: false, connectionType: 'unknown' });
  function refreshWebNetwork(): void {
    if (!native) setNetwork({ connected: online(), connectionType: 'unknown' });
  }

  const onVisibility = () => {
    if (document.visibilityState === 'visible') {
      refreshWebNetwork();
      wake();
    } else {
      cancelWake();
      cancelServiceCheck();
    }
  };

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
            channel = new BroadcastChannel(store.storageKey('fitness-coach-account-v1'));
            channel.addEventListener('message', handleBroadcast);
          }
        }
        if (hasNativeLifecycle) void attachNativeLifecycle();
        else {
          refreshWebNetwork();
          wake();
        }
      }
    })().catch((error) => {
      initialization = undefined;
      state.syncError = message(error);
      throw error;
    });
    return initialization;
  }

  async function refreshNetwork(): Promise<void> {
    const reading = ++networkReading;
    try {
      const status = await Network.getStatus();
      if (reading === networkReading) setNetwork(status);
    } catch {
      // Keep the last network hint if the native plugin could not read it.
    }
  }

  async function attachNativeLifecycle(): Promise<void> {
    const listeners = [
      Network.addListener('networkStatusChange', (status) => {
        networkReading += 1;
        setNetwork(status);
      }),
      App.addListener('appStateChange', ({ isActive }) => {
        suspended = !isActive;
        notifications.setForeground(isActive);
        if (isActive) {
          void notifications.refresh();
          void refreshNetwork().then(wake);
        } else {
          cancelWake();
          cancelServiceCheck();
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
    void refreshNetwork().then(wake);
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
    if (!foreground() || !canContactApi() || state.serviceStatus === 'unavailable') return;
    revoking ??= (async () => {
      for (const session of await store.revocations()) {
        if (!foreground() || !canContactApi() || state.serviceStatus === 'unavailable') return;
        try {
          await api.logout(session);
        } catch (error) {
          if (error instanceof ApiError && error.retryable) return;
          if (!expired(error)) continue;
        }
        await store.removeRevocation(session.token);
      }
    })().catch(() => { /* The persisted revocation can be sent again on the next app wake. */ })
      .finally(() => { revoking = undefined; });
    return revoking;
  }

  async function requestSms(phone: string, intent?: AuthIntent): Promise<SmsChallenge> {
    if (!canContactApi()) throw offlineError();
    return api.requestSms(phone, intent);
  }

  async function verifySms(phone: string, requestId: string, code: string, intent?: AuthIntent, retryKey?: string): Promise<Session> {
    await initialize();
    const previous = active?.session;
    const session = await api.verifySms(phone, requestId, code, intent, retryKey);
    await updateSession(session, Boolean(previous), previous);
    wake();
    return session;
  }

  async function signOut(): Promise<void> {
    await initialize();
    await updateSession(undefined, true, active?.session);
    if (background) wake();
    else void drainRevocations();
  }

  function commit<T>(write: (scope: SessionScope) => Promise<T>): Promise<T> {
    return localWrite(async () => {
      const scope = await requireActive();
      let result: T;
      try {
        result = await write(scope);
      } catch (failure) {
        if (failure instanceof TrainingMealReset || failure instanceof RecordChanged) await publish(scope);
        throw failure;
      }
      await publish(scope);
      if (current(scope)) {
        channel?.postMessage(scope.session.userId);
        if (running?.scope === scope) repeatSync = true;
        else schedule();
      }
      return result;
    });
  }

  function setTrainingPreference(userId: string, setting: TrainingPreference, enabled: boolean, fromIntro = false): Promise<void> {
    return localWrite(async () => {
      const scope = await requireActive();
      if (scope.session.userId !== userId) throw new SessionChanged();
      const changes = { [setting]: enabled, ...(fromIntro ? { introDismissed: true } : {}) };
      const saved = await store.saveTrainingPreferences(scope.session, changes);
      if (!current(scope)) throw new SessionChanged();
      state.trainingPreferences = { ...state.trainingPreferences, ...saved };
      mirrorTrainingPreferences(store.storageKey(userId), changes);
    });
  }

  async function pullRecords(scope: SessionScope, minimumGeneration = 0): Promise<void> {
    const { records, reset, runSync } = await api.records(scope);
    if (!current(scope)) throw new SessionChanged();
    const generation = reset?.generation ?? 0;
    if (generation < Math.max(minimumGeneration, state.resetGeneration)) throw invalidResponse();
    scope.resetSupported = Boolean(reset);
    scope.runSync = runSync;
    await localWrite(async () => {
      await store.merge(scope.session, records, generation);
      await publish(scope);
    });
  }

  async function flushRecords(scope: SessionScope): Promise<void> {
    while (current(scope) && canContactApi()) {
      const { mutations, resetGeneration } = await localWrite(() => store.claim(scope.session, scope.runSync === true));
      if (!mutations.length || !current(scope)) return;
      const { results, reset } = await api.sync(scope, mutations, scope.resetSupported || resetGeneration ? resetGeneration : undefined);
      if (reset && reset.generation !== resetGeneration) {
        if (reset.generation < resetGeneration) throw invalidResponse();
        await pullRecords(scope, reset.generation);
        continue;
      }
      await localWrite(async () => {
        await store.acknowledge(scope.session, results, resetGeneration);
        await publish(scope);
      });
    }
  }

  async function withAuth<T>(fn: (scope: SessionScope) => Promise<T>, requireNetwork = true): Promise<T> {
    const scope = await requireActive();
    if (requireNetwork && !canContactApi()) throw offlineError();
    try {
      const result = await fn(scope);
      if (!current(scope)) throw new SessionChanged();
      return result;
    } catch (error) {
      if (expired(error)) await expire(scope);
      if (error instanceof ApiError && error.code === 'NETWORK_ERROR' && !canContactApi()) throw offlineError();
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

  async function executeAI<T>(scope: SessionScope, kind: AiKind, tier: AiTier, input: object, taskId: string,
    generation: number, lookupOnly = false): Promise<AiResult<T>> {
    if (!(await store.hasAiConsent(scope.session, true))) throw consentRequired();
    if (state.resetGeneration !== generation) throw new TrainingMealReset();
    const request = ++walletRequest;
    try {
      const result = await api.runAI<T>(scope, taskId, kind, tier, input, lookupOnly, scope.resetSupported || generation ? generation : undefined);
      if (!current(scope)) throw new SessionChanged();
      if (state.resetGeneration !== generation) throw new TrainingMealReset();
      if (request === walletRequest) state.wallet = result.wallet;
      return result;
    } catch (error) {
      if (feedbackEnabled && current(scope)) {
        const { reference } = aiFailure(error);
        if (reference) feedback.rememberReference(scope.session.userId, reference);
      }
      throw error;
    }
  }

  async function executeMeal(scope: SessionScope, task: MealTask, generation: number): Promise<{ result: AiResult<MealEstimate>; recoveredLegacy?: boolean }> {
    const { id: mealId, revision, mealType, rows, answers, confirmation, taskId } = task;
    const base = { mealId, revision, mealType, rows };
    const legacy = { ...base, ...(answers ? { answers } : {}) };
    if (!confirmation) {
      return { result: await executeAI<MealEstimate>(scope, 'meal', 'basic', legacy, taskId, generation, task.lookupOnly) };
    }
    const lookupLegacy = async () => ({
      result: await executeAI<MealEstimate>(scope, 'meal', 'basic', legacy, taskId, generation, true), recoveredLegacy: true,
    });
    if (task.replacesLegacyEstimation) {
      try {
        return await lookupLegacy();
      } catch (error) {
        // The same revision may already contain this confirmed request after an interrupted response.
        if (!(error instanceof ApiError && ['AI_TASK_NOT_FOUND', 'AI_TASK_MISMATCH'].includes(error.code))) throw error;
      }
    }
    try {
      return { result: await executeAI<MealEstimate>(scope, 'meal', 'basic', { ...base, confirmation }, taskId, generation) };
    } catch (error) {
      if (task.replacesLegacyEstimation && error instanceof ApiError && error.code === 'AI_TASK_MISMATCH') return lookupLegacy();
      throw error;
    }
  }

  async function flushMeals(scope: SessionScope, wallet: Wallet): Promise<void> {
    const generation = state.resetGeneration;
    if (!(await store.hasAiConsent(scope.session, true))) return;
    for (const queued of await store.mealTasks(scope.session)) {
      if (!current(scope) || !canContactApi()) return;
      const task = await store.mealTask(scope.session, queued.id);
      if (!task || task.taskId !== queued.taskId) continue;
      if (!task.lookupOnly && task.status === 'quota' && wallet.giftCny === 0 && !(wallet.autoPaidMeals && wallet.paidCny > 0)) continue;
      try {
        const { result, recoveredLegacy } = await executeMeal(scope, task, generation);
        wallet = result.wallet;
        const estimate = decodeMealEstimate(result.output);
        if (task.confirmation && !recoveredLegacy) estimate.questions = [];
        await localWrite(() => store.finishMeal(scope.session, task, {
          status: estimate.questions.length ? 'needs_answers' : 'estimated', estimate,
        }, recoveredLegacy));
      } catch (error) {
        if (error instanceof TrainingMealReset) return;
        if (error instanceof ApiError && error.code === 'AI_DATA_RESET') {
          await pullRecords(scope);
          return;
        }
        if (error instanceof ApiError && error.code === 'AI_CONSENT_REQUIRED') return;
        if (expired(error) || error instanceof SessionChanged) throw error;
        if (task.lookupOnly && error instanceof ApiError && error.code === 'AI_TASK_NOT_FOUND') {
          await localWrite(() => store.finishMeal(scope.session, task, { status: 'awaiting_confirmation' }));
        } else {
          const failure = aiFailure(error);
          if (error instanceof ApiError && error.retryable && failure.reason !== 'checking' && failure.reason !== 'released') {
            const detail = aiFailureText(failure, 'meal');
            throw new ApiError(error.code, failure.reference ? detail + ' 参考号 ' + failure.reference : detail, error.status, true);
          }
          await localWrite(() => store.finishMeal(scope.session, task, {
            status: quotaExceeded(error) ? task.confirmation ? 'confirmed_quota' : 'quota' : 'error', estimationFailure: failure,
          }));
        }
      }
      await publish(scope);
    }
  }

  async function syncAccount(scope: SessionScope): Promise<void> {
    state.syncing = true;
    state.syncError = null;
    repeatSync = false;
    let failure: unknown;
    try {
      await pullRecords(scope);
      await flushRecords(scope);
      if (!current(scope) || !canContactApi()) return;
      try {
        await recoverPurchases(scope);
      } catch (error) {
        if (expired(error)) throw error;
        if (error instanceof ApiError && error.retryable) schedule(10_000);
      }
      if (!current(scope) || !canContactApi()) return;
      const wallet = await updateWallet(scope, () => api.wallet(scope));
      await flushMeals(scope, wallet);
      await flushRecords(scope);
      if (current(scope) && canContactApi()) {
        retryAfter = 2_000;
        retryAt = 0;
        rateLimitedUntil = 0;
        state.synced = true;
        channel?.postMessage(scope.session.userId);
      }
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
      failure = error;
      state.syncError = message(error);
    } finally {
      if (current(scope)) {
        state.syncing = false;
        if (failure instanceof ApiError && failure.retryable) {
          retryAt = Date.now() + Math.max(retryAfter, failure.retryAfterMs ?? 0);
          if (failure.status === 429) rateLimitedUntil = retryAt;
          schedule(0);
          retryAfter = Math.min(retryAfter * 2, 60_000);
        } else if (repeatSync) {
          schedule();
        }
      }
    }
  }

  async function sync(): Promise<void> {
    const previous = active;
    await initialize();
    const scope = active;
    if (!scope || (previous && previous !== scope) || !state.session || !canContactApi() || !foreground()) return;
    if (background && !serviceAvailable()) {
      await checkService();
      if (!current(scope) || !foreground() || !canContactApi() || !serviceAvailable()) return;
    }
    if (running?.scope === scope) return running.promise;
    if (Date.now() < rateLimitedUntil) {
      schedule(0);
      return;
    }
    cancelWake();
    const request = syncAccount(scope);
    running = { scope, promise: request };
    try {
      await request;
    } finally {
      if (running?.promise === request) running = undefined;
    }
  }

  async function retryConnection(): Promise<void> {
    await initialize();
    const scope = active;
    if (hasNativeLifecycle) await refreshNetwork();
    else refreshWebNetwork();
    if (scope !== active || !foreground() || !canContactApi()) return;
    if (state.serviceStatus !== 'available') await checkService();
    if (scope && current(scope) && state.serviceStatus === 'available') await sync();
  }

  function list<T = object>(kind: RecordKind): RecordEnvelope<T>[] {
    return state.records[kind] as RecordEnvelope<T>[];
  }

  async function dispose(): Promise<void> {
    disposed = true;
    cancelWake();
    cancelServiceCheck();
    active?.controller.abort();
    active = undefined;
    stopObservingReachability();
    channel?.close();
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      document.removeEventListener('visibilitychange', onVisibility);
    }
    await Promise.allSettled(lifecycleListeners.map((listener) => listener.remove()));
    await Promise.all([store.close(), feedback.close()]);
  }

  function checkFeedbackAccount(scope: SessionScope, userId: string) {
    if (!feedbackEnabled || scope.session.userId !== userId) throw new SessionChanged();
  }

  return {
    state: shallowReadonly(state), initialize, requestSms, verifySms, signOut, sync, retryConnection, dispose, list,
    setTrainingPreference,
    listPurchaseProducts, purchase, retryPurchases,
    setFeedbackEnabled(enabled: boolean) {
      feedbackEnabled = enabled;
    },
    feedbackReferences(userId?: string): string[] {
      return feedbackEnabled && userId && state.session?.userId === userId ? feedback.recentReferences(userId) : [];
    },
    pendingFeedback(userId: string): Promise<FeedbackReport[]> {
      return withAuth((scope) => {
        checkFeedbackAccount(scope, userId);
        return feedback.reports(userId);
      }, false);
    },
    queueFeedback(userId: string, report: FeedbackReport): Promise<void> {
      return withAuth((scope) => {
        checkFeedbackAccount(scope, userId);
        return localWrite(() => feedback.add(userId, report));
      }, false);
    },
    async sendFeedback(userId: string, report: FeedbackReport): Promise<void> {
      await withAuth(async (scope) => {
        checkFeedbackAccount(scope, userId);
        await api.sendFeedback(scope, report);
        if (current(scope)) await feedback.remove(userId, report.reportId);
      });
    },
    storageKey(key: string): string {
      return store.storageKey(key);
    },
    get<T = object>(kind: RecordKind, id: string): RecordEnvelope<T> | undefined {
      return list<T>(kind).find((item) => item.id === id);
    },
    save(kind: RecordKind, id: string, data: object): Promise<void> {
      const generation = kind === 'measurement' ? undefined : state.resetGeneration;
      return commit(({ session }) => store.save(session, [{ kind, id, data }], generation));
    },
    saveMany(changes: readonly RecordChange[], userId?: string, resetGeneration = state.resetGeneration): Promise<void> {
      const generation = changes.some(({ kind }) => kind !== 'measurement') ? resetGeneration : undefined;
      return commit(({ session }) => {
        if (userId && session.userId !== userId) throw new SessionChanged();
        return store.save(session, changes, generation);
      });
    },
    prepareWorkout(id: string, options: WorkoutPreparation) {
      const userId = state.session?.userId;
      const generation = state.resetGeneration;
      return commit(({ session }) => {
        if (session.userId !== userId) throw new SessionChanged();
        return store.prepareWorkout(session, id, options, generation);
      });
    },
    remove(kind: RecordKind, id: string): Promise<void> {
      const generation = kind === 'measurement' ? undefined : state.resetGeneration;
      return commit(({ session }) => store.remove(session, kind, id, generation));
    },
    resolveConflict(kind: RecordKind, id: string, choice: 'local' | 'remote'): Promise<void> {
      const generation = kind === 'measurement' ? undefined : state.resetGeneration;
      return commit(({ session }) => store.resolve(session, kind, id, choice, generation));
    },
    saveMeal(id: string, input: MealInput, details: MealDetailAnswer[] = [], context: MealSaveContext = {}): Promise<void> {
      const generation = context.resetGeneration ?? state.resetGeneration;
      return commit(({ session }) => {
        if (context.userId && session.userId !== context.userId) throw new SessionChanged();
        return store.saveMeal(session, id, input, details, context.expectedRevision, context.draftId, generation);
      });
    },
    confirmMeal(id: string, input: MealInput, confirmation: MealConfirmation, context: MealSaveContext = {}): Promise<void> {
      const generation = context.resetGeneration ?? state.resetGeneration;
      return commit(({ session }) => {
        if (context.userId && session.userId !== context.userId) throw new SessionChanged();
        return store.confirmMeal(session, id, input, confirmation, context.expectedRevision, context.draftId, generation);
      });
    },
    answerMeal(id: string, answers: Record<string, string>): Promise<void> {
      const generation = state.resetGeneration;
      return commit(({ session }) => store.answerMeal(session, id, answers, generation));
    },
    retryMeal(id: string): Promise<void> {
      const generation = state.resetGeneration;
      return commit(({ session }) => store.retryMeal(session, id, generation));
    },
    async createShare(planId: string): Promise<string> {
      return withAuth(async (scope) => {
        await pullRecords(scope);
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
    runAI<T = object>(kind: AiKind, tier: AiTier, input: object, taskId = newId(),
      expected?: { userId: string; messageRecordId?: string; lookupOnly?: boolean; resetGeneration?: number }): Promise<AiResult<T>> {
      const generation = expected?.resetGeneration ?? state.resetGeneration;
      return withAuth(async (scope) => {
        if (expected && scope.session.userId !== expected.userId) throw new SessionChanged();
        if (!(await store.hasAiConsent(scope.session, false))) throw consentRequired();
        await pullRecords(scope);
        await flushRecords(scope);
        if (state.resetGeneration !== generation) throw new TrainingMealReset();
        const messageId = expected?.messageRecordId;
        if (messageId && state.conflicts.some(({ kind, id }) => kind === 'coach' && id === messageId)) {
          await localWrite(() => store.resolve(scope.session, 'coach', messageId, 'remote'));
          await publish(scope);
          throw new ApiError('COACH_MESSAGE_CHANGED', '已同步其他设备的请求状态。请查看这条消息。', 409);
        }
        try {
          return await executeAI<T>(scope, kind, tier, input, taskId, generation, expected?.lookupOnly);
        } catch (error) {
          if (error instanceof ApiError && error.code === 'AI_DATA_RESET') await pullRecords(scope);
          throw error;
        }
      });
    },
  };
}

export const client = createClient();
