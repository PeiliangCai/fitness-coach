import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { ApiError, FitnessApi } from '../src/core/api';
import type { RequestSession } from '../src/core/api';
import { createClient, newId } from '../src/core/client';
import type { AiResult, CloudRecord, MealData, Mutation, MutationResult, Session } from '../src/core/types';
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
  charges = new Map<string, AiResult>();
  holdRecords?: { userId: string; started: () => void; release: Promise<void> };

  override async verifySms(phone: string, _requestId: string, _code: string): Promise<Session> {
    return { phone, userId: phone, token: newId() };
  }

  override async logout(): Promise<void> {}

  override async records(auth: RequestSession): Promise<CloudRecord[]> {
    const userId = auth.session.userId;
    const hold = this.holdRecords;
    if (hold?.userId === userId) {
      hold.started();
      await hold.release;
    }
    const records = [...this.remote].filter(([key]) => key.startsWith(`${userId}/`)).map(([, record]) => record);
    return structuredClone(records);
  }

  override async sync(auth: RequestSession, mutations: Mutation[]): Promise<MutationResult[]> {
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
    return structuredClone(results);
  }

  override async wallet(auth: RequestSession) {
    const charged = [...this.charges.keys()].filter((key) => key.startsWith(`${auth.session.userId}/`)).length;
    return { giftCny: 10 - charged, paidCny: 0, autoPaidMeals: false };
  }

  override async runAI<T>(auth: RequestSession, taskId: string, kind: string, _tier: string, input: object): Promise<AiResult<T>> {
    assert.equal(kind, 'meal');
    this.aiAttempts.push(taskId);
    const key = `${auth.session.userId}/${taskId}`;
    let result = this.charges.get(key);
    if (!result) {
      const wallet = await this.wallet(auth);
      const hasAnswers = 'answers' in input;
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

test('取得同意后补估餐食，回执丢失时续用同一个任务号和账单', async () => {
  const api = new FixtureApi();
  const database = newId();
  const view = createClient({ api, store: new AccountStore(database), background: false });
  await view.verifySms(phoneA, 'challenge', '000000');
  await view.saveMeal('lunch', meal);
  await view.sync();
  assert.equal(view.get<MealData>('meal', 'lunch')?.data.status, 'pending');
  assert.equal(api.aiAttempts.length, 0);
  await assert.rejects(view.runAI('plan', 'basic', {}), { code: 'AI_CONSENT_REQUIRED' });

  await view.save('profile', 'main', { aiConsent: true });
  api.loseAiReply = true;
  await view.sync();
  assert.equal(api.charges.size, 1);
  assert.equal(view.get<MealData>('meal', 'lunch')?.data.status, 'pending');
  await view.dispose();

  const recovered = createClient({ api, store: new AccountStore(database), background: false });
  await recovered.sync();
  assert.equal(api.aiAttempts[1], api.aiAttempts[0]);
  assert.equal(api.charges.size, 1);
  assert.equal(recovered.get<MealData>('meal', 'lunch')?.data.status, 'needs_answers');
  await recovered.answerMeal('lunch', { amount: '平勺' });
  await recovered.sync();
  const finished = recovered.get<MealData>('meal', 'lunch')?.data;
  assert.equal(finished?.revision, 2);
  assert.equal(finished?.status, 'estimated');
  assert.equal(api.charges.size, 2);
  await recovered.save('profile', 'main', { aiConsent: false });
  await recovered.saveMeal('another', meal);
  await recovered.sync();
  assert.equal(recovered.get<MealData>('meal', 'another')?.data.status, 'pending');
  assert.equal(api.aiAttempts.length, 3);
  await recovered.dispose();
});
