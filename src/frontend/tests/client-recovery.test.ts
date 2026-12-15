import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { aiFailure, aiFailureText, mealFailure } from '../src/core/aiFeedback';
import { ApiError, FitnessApi } from '../src/core/api';
import type { RequestSession } from '../src/core/api';
import { createClient, newId } from '../src/core/client';
import type { AiResult, CloudRecord, MealData, Mutation, MutationResult, RecordSnapshot, Session, SyncReceipt } from '../src/core/types';
import { AccountStore } from '../src/storage/account-store';

const phoneA = '+8613800000000';
const phoneB = '+8613900000000';

class FixtureApi extends FitnessApi {
  remote = new Map<string, CloudRecord>();
  acknowledged = new Map<string, MutationResult>();
  mutations: Mutation[] = [];
  loseSyncReply = false;
  loseAiReply = false;
  aiAttempts: string[] = [];
  aiLookups: string[] = [];
  aiInputs: object[] = [];
  charges = new Map<string, AiResult>();
  holdRecords?: { userId: string; started: () => void; release: Promise<void> };

  override async verifySms(phone: string, _requestId: string, _code: string): Promise<Session> {
    return { phone, userId: phone, token: newId() };
  }

  override async logout(): Promise<void> {}

  override async records(auth: RequestSession): Promise<RecordSnapshot> {
    const userId = auth.session.userId;
    const hold = this.holdRecords;
    if (hold?.userId === userId) {
      hold.started();
      await hold.release;
    }
    const records = [...this.remote].filter(([key]) => key.startsWith(`${userId}/`)).map(([, record]) => record);
    return { records: structuredClone(records) };
  }

  override async sync(auth: RequestSession, mutations: Mutation[]): Promise<SyncReceipt> {
    const userId = auth.session.userId;
    this.mutations.push(...structuredClone(mutations));
    const results = mutations.map((mutation) => {
      const opKey = `${userId}/${mutation.operationId}`;
      const repeated = this.acknowledged.get(opKey);
      if (repeated) return repeated;

      const { kind, id, data, deleted, operationId, baseVersion } = mutation;
      const key = `${userId}/${kind}/${id}`;
      const current = this.remote.get(key) ?? { kind, id, version: 0, data: null, deleted: true };
      let result: MutationResult = { operationId, status: 'conflict', record: current };
      if (current.version === baseVersion) {
        const record = { kind, id, version: current.version + 1, data, deleted };
        this.remote.set(key, record);
        result = { operationId, status: 'applied', record };
      }
      this.acknowledged.set(opKey, result);
      return result;
    });
    if (this.loseSyncReply) {
      this.loseSyncReply = false;
      throw new ApiError('NETWORK_ERROR', '模拟同步回执丢失', 0, true);
    }
    return { results: structuredClone(results) };
  }

  override async wallet(auth: RequestSession) {
    const charged = [...this.charges.keys()].filter((key) => key.startsWith(`${auth.session.userId}/`)).length;
    return { giftCny: 10 - charged, paidCny: 0, autoPaidMeals: false };
  }

  override async runAI<T>(auth: RequestSession, taskId: string, kind: string, _tier: string, input: object, lookupOnly = false): Promise<AiResult<T>> {
    assert.equal(kind, 'meal');
    const key = `${auth.session.userId}/${taskId}`;
    let result = this.charges.get(key);
    if (lookupOnly) {
      this.aiLookups.push(taskId);
      if (!result) throw new ApiError('AI_TASK_NOT_FOUND', '任务不存在', 404);
      return { ...structuredClone(result), wallet: await this.wallet(auth) } as AiResult<T>;
    }
    this.aiAttempts.push(taskId);
    this.aiInputs.push(structuredClone(input));
    if (!result) {
      const wallet = await this.wallet(auth);
      const hasAnswers = 'answers' in input || 'confirmation' in input;
      result = {
        output: {
          ranges: { kcal: [60, 90], protein: [2, 3], carbs: [8, 14], fat: [1, 2] },
          questions: hasAnswers ? [] : [{ id: 'amount', prompt: '平勺还是满勺？', options: ['平勺', '满勺'] }],
          assumptions: ['按记录的量估算'],
        },
        costCny: 1,
        wallet: { ...wallet, giftCny: wallet.giftCny - 1 },
      };
      this.charges.set(key, result);
    }
    if (this.loseAiReply) {
      this.loseAiReply = false;
      throw new ApiError('NETWORK_ERROR', '模拟 AI 回执丢失', 0, true);
    }
    return { ...structuredClone(result), wallet: await this.wallet(auth) } as AiResult<T>;
  }
}

const measurement = (weightKg: number) => ({ date: '2026-12-01', weightKg });
const meal = { date: '2026-12-01', mealType: 'lunch', rows: [{ food: '无糖豆浆', amount: '半瓶', note: '500 毫升装' }] };

test('旧估餐终态用新修订重试，保留原话和答案，只结算成功的一次', async () => {
  const api = new FixtureApi();
  const view = createClient({ api, store: new AccountStore(newId()), background: false });
  await view.verifySms(phoneA, 'challenge', '000000');
  await view.save('profile', 'main', { aiConsent: true });
  const previous = {
    ...meal, revision: 7, status: 'error' as const, answers: { amount: '平勺' },
    estimationTaskId: 'old-task', errorMessage: '模型结果格式不完整，额度已释放。'
  };
  await view.save('meal', 'old-lunch', previous);
  await view.sync();

  const failed = mealFailure(view.get<MealData>('meal', 'old-lunch')!.data);
  assert.equal(failed.reason, 'released');
  assert.doesNotMatch(aiFailureText(failed, 'meal'), /模型|额度已释放/);
  await view.retryMeal('old-lunch');
  const pending = view.get<MealData & { estimationTaskId?: string }>('meal', 'old-lunch')!.data;
  assert.equal(pending.revision, 8);
  assert.notEqual(pending.estimationTaskId, previous.estimationTaskId);
  assert.equal(pending.errorMessage, undefined);
  assert.deepEqual(pending.rows, previous.rows);
  assert.deepEqual(pending.answers, previous.answers);

  await view.sync();
  await view.sync();
  assert.equal(api.charges.size, 1);
  assert.equal(view.get<MealData>('meal', 'old-lunch')?.data.status, 'estimated');
  await view.dispose();
});

test('估餐尚待确认时保持任务号和修订，反馈只展示公开参考号', async () => {
  const api = new FixtureApi();
  const view = createClient({ api, store: new AccountStore(newId()), background: false });
  await view.verifySms(phoneA, 'challenge', '000000');
  const failure = aiFailure(new ApiError('AI_USAGE_PENDING', '上游账本与内部模型（排查号：ABCDEF123456）'));
  assert.deepEqual(failure, { reason: 'checking', reference: 'ABCDEF123456' });
  const previous = { ...meal, revision: 3, status: 'error', estimationTaskId: 'keep-task', estimationFailure: failure };
  await view.save('meal', 'checking', previous);
  await view.retryMeal('checking');
  const current = view.get<MealData & { estimationTaskId: string }>('meal', 'checking')!.data;
  assert.equal(current.revision, 3);
  assert.equal(current.estimationTaskId, 'keep-task');
  assert.doesNotMatch(aiFailureText(failure, 'meal'), /账本|模型/);
  await view.dispose();
});

test('账号同步后，另一设备继续同一条教练消息只扣一次且其他账号不可读', async () => {
  class CoachApi extends FixtureApi {
    override async runAI<T>(auth: RequestSession, taskId: string, kind: string): Promise<AiResult<T>> {
      assert.equal(kind, 'chat');
      this.aiAttempts.push(taskId);
      const key = auth.session.userId + '/' + taskId;
      const result = this.charges.get(key) ?? {
        output: { reply: '把训练顺延一天。', options: [] },
        costCny: 0.02,
        wallet: await this.wallet(auth),
      };
      if (!this.charges.has(key)) {
        this.charges.set(key, result);
        throw new ApiError('NETWORK_ERROR', '模拟回复失联', 0, true);
      }
      return result as AiResult<T>;
    }
  }
  const api = new CoachApi();
  const first = createClient({ api, store: new AccountStore(newId()), background: false });
  const second = createClient({ api, store: new AccountStore(newId()), background: false });
  const taskId = newId();
  const messageRecordId = 'message-' + taskId;
  const input = { message: '周三加班怎么办？', preferences: { availability: '每周 3 天' } };
  const message = { id: taskId, role: 'user', content: input.message, request: { id: taskId, input } };
  await first.verifySms(phoneA, 'challenge', '000000');
  await first.save('profile', 'main', { aiConsent: true });
  await first.saveMany([{ kind: 'coach', id: messageRecordId, data: { type: 'message', message } }], phoneA);
  await assert.rejects(first.runAI('chat', 'basic', input, taskId, { userId: phoneA, messageRecordId }), { code: 'NETWORK_ERROR' });

  await second.verifySms(phoneB, 'challenge', '000000');
  await second.sync();
  assert.deepEqual(second.list('coach'), []);
  await assert.rejects(second.saveMany([{ kind: 'coach', id: messageRecordId, data: { message } }], phoneA), { name: 'Error' });
  await second.signOut();
  await second.verifySms(phoneA, 'challenge', '000000');
  await second.sync();
  assert.deepEqual(second.get('coach', messageRecordId)?.data, { type: 'message', message });
  await second.runAI('chat', 'basic', input, taskId, { userId: phoneA, messageRecordId });
  assert.deepEqual(api.aiAttempts, [taskId, taskId]);
  assert.equal(api.charges.size, 1);
  await first.dispose();
  await second.dispose();
});

test('断网保存并重启后，丢失回执的操作保留标识和版本', async () => {
  const api = new FixtureApi();
  const database = newId();
  const offline = createClient({ api, store: new AccountStore(database), background: false, online: () => false });
  await offline.verifySms(phoneA, 'challenge', '000000');
  await offline.saveMany([
    { kind: 'workout', id: 'training', data: { repetitions: 5 } },
    { kind: 'measurement', id: 'morning', data: measurement(72) },
  ]);
  assert.equal(offline.state.pending, 2);
  await offline.dispose();

  const upload = createClient({ api, store: new AccountStore(database), background: false });
  await upload.initialize();
  assert.equal(upload.get<{ weightKg: number }>('measurement', 'morning')?.data.weightKg, 72);
  api.loseSyncReply = true;
  await upload.sync();
  assert.equal(upload.state.pending, 2);
  await upload.save('workout', 'training', { repetitions: 6 });
  await upload.dispose();

  const recovered = createClient({ api, store: new AccountStore(database), background: false });
  await recovered.initialize();
  await recovered.sync();
  assert.deepEqual(api.mutations.slice(0, 2), api.mutations.slice(2, 4));
  assert.equal(api.mutations[4].baseVersion, 1);
  assert.equal(api.acknowledged.size, 3);
  assert.equal(api.remote.size, 2);
  assert.equal(recovered.state.pending, 0);
  assert.equal(recovered.get('workout', 'training')?.version, 2);
  await recovered.dispose();
});

test('切换账号时不发布旧请求，账号的离线内容依旧可恢复', async () => {
  const api = new FixtureApi();
  const db = new AccountStore(newId());
  const view = createClient({ api, store: db, background: false });
  await view.verifySms(phoneA, 'challenge', '000000');
  await view.saveMeal('private-meal', meal);
  let resume!: () => void;
  let reached!: () => void;
  const release = new Promise<void>((resolve) => { resume = resolve; });
  const started = new Promise<void>((resolve) => { reached = resolve; });
  api.holdRecords = { userId: phoneA, started: reached, release };
  const oldSync = view.sync();
  await started;

  await view.signOut();
  await view.verifySms(phoneB, 'challenge', '000000');
  await view.save('measurement', 'only-B', measurement(85));
  await view.sync();
  resume();
  await oldSync;
  assert.equal(view.state.session?.userId, phoneB);
  assert.deepEqual(view.list('meal'), []);
  assert.equal(api.remote.has(`${phoneB}/meal/private-meal`), false);
  assert.equal(api.remote.has(`${phoneA}/meal/private-meal`), false);

  await view.signOut();
  await view.verifySms(phoneA, 'challenge', '000000');
  assert.equal(view.get<MealData>('meal', 'private-meal')?.data.rows[0].note, '500 毫升装');
  assert.deepEqual(view.list('measurement'), []);
  await view.dispose();
});

test('不同设备编辑冲突可以保留本机修订，删除标记保持同步', async () => {
  const api = new FixtureApi();
  const view = createClient({ api, store: new AccountStore(newId()), background: false });
  await view.verifySms(phoneA, 'challenge', '000000');
  await view.save('measurement', 'weight', measurement(70));
  await view.sync();

  await view.save('measurement', 'weight', measurement(71));
  api.remote.set(`${phoneA}/measurement/weight`, {
    kind: 'measurement', id: 'weight', version: 2, data: measurement(74), deleted: false,
  });
  await view.sync();
  assert.deepEqual(view.state.conflicts[0]?.local.data, measurement(71));
  assert.deepEqual(view.state.conflicts[0]?.remote.data, measurement(74));
  await view.resolveConflict('measurement', 'weight', 'local');
  await view.sync();
  assert.equal(view.state.conflicts.length, 0);
  assert.equal(view.get('measurement', 'weight')?.version, 3);

  await view.remove('measurement', 'weight');
  await view.sync();
  assert.equal(view.get('measurement', 'weight'), undefined);
  assert.equal(api.remote.get(`${phoneA}/measurement/weight`)?.deleted, true);
  await view.dispose();
});

test('离线仅保存的餐食在重开、同步和授权后均待核对，显式确认后用同一任务号恢复账单', async () => {
  const api = new FixtureApi();
  const database = newId();
  const view = createClient({ api, store: new AccountStore(database), background: false, online: () => false });
  await view.verifySms(phoneA, 'challenge', '000000');
  await view.saveMeal('lunch', meal, [], { draftId: 'saved-draft', userId: phoneA });
  await view.sync();
  assert.equal(view.get<MealData>('meal', 'lunch')?.data.status, 'awaiting_confirmation');
  assert.equal(api.aiAttempts.length, 0);
  await view.dispose();

  const online = createClient({ api, store: new AccountStore(database), background: false });
  await online.sync();
  assert.equal(online.state.savedMealDrafts.get('lunch'), 'saved-draft');
  await assert.rejects(online.runAI('plan', 'basic', {}), { code: 'AI_CONSENT_REQUIRED' });
  await online.save('profile', 'main', { aiConsent: true });
  await online.sync();
  assert.equal(online.get<MealData>('meal', 'lunch')?.data.status, 'awaiting_confirmation');
  assert.equal(api.aiAttempts.length + api.aiLookups.length, 0);
  const confirmation = { details: [] };
  const context = { expectedRevision: 1, draftId: 'confirmed-draft', userId: phoneA };
  await Promise.all([online.confirmMeal('lunch', meal, confirmation, context), online.confirmMeal('lunch', meal, confirmation, context)]);
  api.loseAiReply = true;
  await online.sync();
  assert.equal(api.charges.size, 1);
  assert.deepEqual(api.aiInputs[0], { mealId: 'lunch', revision: 2, mealType: meal.mealType, rows: meal.rows, confirmation });
  assert.equal(online.get<MealData>('meal', 'lunch')?.data.status, 'confirmed_pending');
  await online.dispose();

  const recovered = createClient({ api, store: new AccountStore(database), background: false });
  await recovered.sync();
  assert.equal(recovered.state.savedMealDrafts.get('lunch'), 'confirmed-draft');
  assert.equal(api.aiAttempts[1], api.aiAttempts[0]);
  assert.equal(api.charges.size, 1);
  const finished = recovered.get<MealData>('meal', 'lunch')?.data;
  assert.equal(finished?.revision, 2);
  assert.equal(finished?.status, 'estimated');
  assert.deepEqual(finished.estimate?.questions, []);
  await recovered.save('profile', 'main', { aiConsent: false });
  await recovered.confirmMeal('another', meal, confirmation);
  await recovered.sync();
  assert.equal(recovered.get<MealData>('meal', 'another')?.data.status, 'confirmed_pending');
  assert.equal(api.aiAttempts.length, 2);
  await recovered.dispose();
});

test('升级只查询旧待处理任务，保留已发出的结果与原先的澄清流程', async () => {
  const api = new FixtureApi();
  const recovered = createClient({ api, store: new AccountStore(newId()), background: false });
  const session = await recovered.verifySms(phoneA, 'challenge', '000000');
  await recovered.save('profile', 'main', { aiConsent: true });
  await recovered.save('meal', 'legacy-local', { ...meal, revision: 1, status: 'pending', estimationTaskId: 'never-sent' });
  await recovered.save('meal', 'legacy-sent', { ...meal, revision: 1, status: 'pending', estimationTaskId: 'already-sent' });
  await api.runAI({ session, signal: new AbortController().signal }, 'already-sent', 'meal', 'basic', { ...meal, mealId: 'legacy-sent', revision: 1 });
  await recovered.sync();
  assert.equal(recovered.get<MealData>('meal', 'legacy-local')?.data.status, 'awaiting_confirmation');
  assert.equal(recovered.get<MealData>('meal', 'legacy-sent')?.data.status, 'needs_answers');
  assert.deepEqual(api.aiLookups.sort(), ['already-sent', 'never-sent']);
  assert.deepEqual(api.aiAttempts, ['already-sent']);
  await recovered.answerMeal('legacy-sent', { amount: '平勺' });
  await recovered.sync();
  assert.equal(recovered.get<MealData>('meal', 'legacy-sent')?.data.status, 'estimated');
  assert.equal(api.charges.size, 2);
  await recovered.dispose();
});
