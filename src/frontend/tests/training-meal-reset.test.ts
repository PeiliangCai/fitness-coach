import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { FitnessApi } from '../src/core/api';
import { createClient, newId } from '../src/core/client';
import type { CloudRecord, Mutation, MutationResult } from '../src/core/types';
import { AccountStore } from '../src/storage/account-store';
import { coachConversationKey, coachWorkKey, mealDraftPrefix, resetCacheKey, workoutResumeKey } from '../src/storage/training-meal-cache';

const cutoff = '2026-12-03T07:00:00.000Z';
const account = { userId: 'first-account', token: 'first-token', phone: '+8613800000000' };
const other = { userId: 'other-account', token: 'other-token', phone: '+8613900000000' };
const wallet = { giftCny: 12.5, paidCny: 20, autoPaidMeals: true };
const endpoint = 'https://reset.test/api/v1';
const mealInput = { date: '2026-12-03', mealType: 'lunch', rows: [{ food: '饭', amount: '半碗', note: '' }] };
const record = (kind: CloudRecord['kind'], id: string, data: object | null, version = 1): CloudRecord =>
  ({ kind, id, data, version, deleted: data === null });

function storageFixture(t: TestContext): Storage {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const values = new Map<string, string>();
  const storage: Storage = {
    get length() { return values.size; },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => [...values.keys()][index] ?? null,
    removeItem: (key) => { values.delete(key); },
    setItem: (key, value) => { values.set(key, value); },
  };
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  });
  return storage;
}

test('账号快照重置离线队列、冲突和草稿，并保留身体资料、对话、偏好和新记录', async (t) => {
  const store = new AccountStore(newId());
  const storage = storageFixture(t);
  const scope = (key: string) => store.storageKey(key);
  const ask = { id: 'linked', role: 'assistant', content: '旧训练草案已整理。', draftId: 'old' };
  const normal = { id: 'normal', role: 'user', content: '组间为什么要做呼吸放松？' };
  const profile = { heightCm: 170, aiConsent: true, reminderTime: '19:30', nutritionTarget: { kcal: 2000 } };
  const { nutritionTarget: _oldTarget, ...body } = profile;
  const oldRecords = [
    record('plan', 'old-plan', { name: '旧配置' }),
    record('workout', 'old-workout', { title: '前次训练', status: 'inProgress', activeSet: { startedAt: cutoff } }),
    record('meal', 'old-meal', { ...mealInput, revision: 1, status: 'pending' }),
    record('profile', 'main', profile),
    record('measurement', 'cloud-weight', { date: '2026-12-01', weightKg: 72 }),
    record('coach', 'message-linked', { type: 'message', message: ask }),
    record('coach', 'draft-old', { type: 'draft', draft: { id: 'old' } }),
  ];
  await store.setSession(undefined, other);
  await store.save(other, [{ kind: 'plan', id: 'other-plan', data: { name: '另一账号' } }]);
  await store.setSession(other, account);
  await store.saveTrainingPreferences(account, { rest: true, overlay: true, daily: true });
  await store.merge(account, oldRecords);
  await store.save(account, [
    { kind: 'plan', id: 'local-plan', data: { name: '未传训练' } },
    { kind: 'workout', id: 'old-workout', data: { title: '离线更改', status: 'complete' } },
    { kind: 'profile', id: 'main', data: { ...profile, heightCm: 171, nutritionTarget: { kcal: 2200 } } },
    { kind: 'measurement', id: 'offline-weight', data: { date: '2026-12-02', weightKg: 71 } },
    { kind: 'coach', id: 'message-normal', data: { type: 'message', message: normal } },
    { kind: 'coach', id: 'draft-local', data: { type: 'draft', draft: { id: 'local' } } },
  ]);
  const { mutations } = await store.claim(account);
  await store.acknowledge(account, [{
    operationId: mutations.find(({ id }) => id === 'old-workout')!.operationId,
    status: 'conflict', record: record('workout', 'old-workout', { title: '其他设备更新' }, 2),
  }]);
  await store.saveMeal(account, 'local-meal', mealInput, [], 0, 'editing');

  const prefix = mealDraftPrefix(account.userId);
  const preferences = { goal: '提高体能', equipment: '哑铃' };
  const oldCoachKey = scope(coachConversationKey(account.userId));
  const coachDraft = { id: 'old', intent: 'plan', proposal: { plan: { name: '旧草案', days: [] } } };
  storage.setItem(oldCoachKey, JSON.stringify({
    version: 2, tier: 'premium', stage: 'planReady', preferences, workout: { id: 'old-workout' },
    composer: '把旧草案改成四组', revision: { draftId: 'old', part: 'plan' },
    messages: [normal, ask, {
      id: 'open-task', content: '请解释之前的安排', role: 'user',
      request: { kind: 'chat', input: { history: [{ role: 'assistant', content: '旧草案具体组数' }] } },
    }],
    drafts: [coachDraft],
    journal: [
      { kind: 'coach', id: 'draft-old', data: { type: 'draft', draft: coachDraft } },
      { kind: 'coach', id: 'message-normal', data: { type: 'message', message: normal } },
    ],
  }));
  storage.setItem(scope(coachWorkKey(account.userId)), '{"task":"旧版教练"}');
  for (const key of [prefix + 'editor', prefix + 'answers.old-meal', workoutResumeKey(account.userId)]) {
    storage.setItem(scope(key), '{"old":true}');
  }
  const otherDraftKey = scope(mealDraftPrefix(other.userId) + 'editor');
  storage.setItem(otherDraftKey, '{"other":true}');
  const unscopedDraftKey = prefix + 'editor';
  storage.setItem(unscopedDraftKey, '{"endpoint":"another"}');

  const newTarget = { kcal: 1800 };
  const cloud = new Map<string, CloudRecord>([
    record('plan', 'old-plan', null, 2), record('workout', 'old-workout', null, 3), record('meal', 'old-meal', null, 2),
    record('coach', 'draft-old', null, 2), record('plan', 'fresh-cloud-plan', { name: '新计划' }),
    record('profile', 'main', { ...body, nutritionTarget: newTarget }, 3),
    record('measurement', 'cloud-weight', { date: '2026-12-01', weightKg: 72 }),
    record('coach', 'message-linked', { type: 'message', message: {
      id: ask.id, role: ask.role, content: ask.content, omitFromHistory: true,
    } }, 2),
  ].map((entry) => [entry.id, entry]));
  const uploads: { mutations: Mutation[]; resetGeneration: number }[] = [];
  const marker = { resetGeneration: 1, resetCutoff: cutoff };
  t.mock.method(globalThis, 'fetch', async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/records?')) return Response.json({ records: [...cloud.values()], ...marker });
    if (url.endsWith('/wallet')) return Response.json(wallet);
    if (url.endsWith('/sync')) {
      const batch = JSON.parse(String(init?.body)) as (typeof uploads)[number];
      uploads.push(batch);
      const results = batch.mutations.map(({ operationId, kind, id, data, baseVersion, deleted }) => {
        assert.equal(baseVersion, cloud.get(id)?.version ?? 0);
        const saved = { kind, id, data, version: baseVersion + 1, deleted };
        cloud.set(id, saved);
        return { operationId, status: 'applied', record: saved };
      });
      return Response.json({ results, ...marker });
    }
    assert.fail(`Unexpected URL ${url}`);
  });

  const client = createClient({ api: new FitnessApi(endpoint), store, background: false });
  t.after(() => client.dispose());
  await client.initialize();
  assert.equal(client.state.conflicts.length, 1);
  await client.sync();
  assert.equal(client.state.syncError, null);
  assert.equal(client.state.resetGeneration, 1);
  assert.equal(client.state.pending, 0);
  assert.deepEqual(client.state.conflicts, []);
  assert.deepEqual(client.state.savedMealDrafts.size, 0);
  assert.deepEqual(client.list('plan').map(({ id }) => id), ['fresh-cloud-plan']);
  assert.deepEqual(client.list('workout'), []);
  assert.deepEqual(client.list('meal'), []);
  assert.deepEqual(client.get('profile', 'main')?.data, { ...body, heightCm: 171, nutritionTarget: newTarget });
  assert.deepEqual(client.list('measurement').map(({ id }) => id), ['cloud-weight', 'offline-weight']);
  assert.deepEqual(client.list('coach').map(({ id }) => id), ['message-linked', 'message-normal']);
  assert.deepEqual(client.state.trainingPreferences, { rest: true, overlay: true, daily: true });
  assert.deepEqual(client.state.wallet, wallet);
  assert.ok(uploads.every(({ resetGeneration }) => resetGeneration === 1));
  assert.deepEqual(uploads.flatMap(({ mutations }) => mutations.map(({ id }) => id)).sort(),
    ['main', 'message-normal', 'offline-weight']);

  const coachKey = scope(resetCacheKey(coachConversationKey(account.userId), 1));
  const clean = JSON.parse(storage.getItem(coachKey)!);
  assert.deepEqual(clean.preferences, preferences);
  assert.deepEqual(clean.drafts, []);
  assert.equal(clean.composer, '');
  assert.equal(clean.stage, 'open');
  assert.equal(clean.workout, undefined);
  assert.equal(clean.messages[1].draftId, undefined);
  assert.equal(clean.messages[1].omitFromHistory, true);
  assert.equal(clean.messages[2].request, undefined);
  assert.equal(clean.messages[2].localOnly, true);
  assert.deepEqual(clean.journal.map(({ id }: { id: string }) => id), ['message-normal']);
  for (const key of [prefix + 'editor', prefix + 'answers.old-meal', workoutResumeKey(account.userId),
    coachConversationKey(account.userId), coachWorkKey(account.userId)]) assert.equal(storage.getItem(scope(key)), null);
  assert.ok(storage.getItem(otherDraftKey));
  assert.ok(storage.getItem(unscopedDraftKey));

  const newDraftKey = scope(resetCacheKey(prefix + 'editor', 1));
  storage.setItem(newDraftKey, '{"new":true}');
  await client.saveMany([{ kind: 'plan', id: 'fresh-local-plan', data: { name: '设备新建' } }]);
  await client.saveMeal('fresh-local-meal', mealInput);
  await assert.rejects(client.saveMany([{ kind: 'plan', id: 'revived', data: { name: '旧设备内存' } }], account.userId, 0),
    /数据已重置/);
  await store.merge(account, oldRecords);
  await client.sync();
  await client.sync();
  assert.equal(client.get('plan', 'old-plan'), undefined);
  assert.ok(client.get('plan', 'fresh-local-plan'));
  assert.ok(client.get('meal', 'fresh-local-meal'));
  assert.equal(storage.getItem(newDraftKey), '{"new":true}');
  assert.deepEqual(JSON.parse(storage.getItem(coachKey)!), clean);

  await store.setSession(account, other);
  assert.equal((await store.view(other)).resetGeneration, 0);
  assert.equal((await store.view(other)).records.plan[0]?.id, 'other-plan');
  assert.ok(storage.getItem(otherDraftKey));
});

test('上传与重置竞争时先重拉快照，快照重试只提交保留的更改', async (t) => {
  const store = new AccountStore(newId());
  await store.setSession(undefined, account);
  const client = createClient({ api: new FitnessApi(endpoint), store, background: false });
  t.after(() => client.dispose());
  const saved = new Map<string, CloudRecord>();
  const acknowledged = new Map<string, MutationResult>();
  const uploads: Array<{ resetGeneration: number; ids: string[] }> = [];
  let generation = 0;
  let loseSnapshot = false;
  const marker = () => ({ resetGeneration: generation, resetCutoff: generation ? cutoff : null });
  t.mock.method(globalThis, 'fetch', async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/records?')) {
      if (loseSnapshot) {
        loseSnapshot = false;
        return Response.json({ code: 'RETRY', message: '快照暂不可用', retryable: true }, { status: 503 });
      }
      return Response.json({ records: [...saved.values()], ...marker() });
    }
    if (url.endsWith('/wallet')) return Response.json(wallet);
    if (url.endsWith('/sync')) {
      const { resetGeneration, mutations } = JSON.parse(String(init?.body)) as { resetGeneration: number; mutations: Mutation[] };
      uploads.push({ resetGeneration, ids: mutations.map(({ id }) => id) });
      if (!generation) {
        generation = 1;
        loseSnapshot = true;
      }
      const results = mutations.map(({ operationId, kind, id, data }): MutationResult => {
        if (kind === 'plan' && resetGeneration < generation) {
          return { operationId, status: 'reset', record: record(kind, id, null, 0) };
        }
        const previous = acknowledged.get(operationId);
        if (previous) return previous;
        const current = record(kind, id, data);
        saved.set(id, current);
        const result: MutationResult = { operationId, status: 'applied', record: current };
        acknowledged.set(operationId, result);
        return result;
      });
      return Response.json({ results, ...marker() });
    }
    assert.fail(`Unexpected URL ${url}`);
  });

  await client.initialize();
  await client.saveMany([
    { kind: 'plan', id: 'stale-plan', data: { name: '离线预存' } },
    { kind: 'measurement', id: 'weight', data: { weightKg: 72.3 } },
  ]);
  await client.sync();
  assert.equal(client.state.syncError, '快照暂不可用');
  assert.equal(client.state.resetGeneration, 0);
  assert.equal(uploads.length, 1);
  await client.sync();
  assert.equal(client.state.syncError, null);
  assert.equal(client.state.resetGeneration, 1);
  assert.equal(client.get('plan', 'stale-plan'), undefined);
  assert.ok(client.get('measurement', 'weight'));
  assert.deepEqual(uploads, [
    { resetGeneration: 0, ids: ['weight', 'stale-plan'] },
    { resetGeneration: 1, ids: ['weight'] },
  ]);
  assert.equal(acknowledged.size, 1);
});

test('营养目标已冻结待传时，重置仍保留随后保存的身体资料', async (t) => {
  const store = new AccountStore(newId());
  t.after(() => store.close());
  await store.setSession(undefined, account);
  await store.merge(account, [record('profile', 'main', { heightCm: 170 })]);
  await store.save(account, [{ kind: 'profile', id: 'main', data: { heightCm: 170, nutritionTarget: { kcal: 2200 } } }]);
  const { mutations: [old] } = await store.claim(account);
  await store.save(account, [{ kind: 'profile', id: 'main', data: { heightCm: 172 } }]);
  await store.merge(account, [record('profile', 'main', { heightCm: 170 }, 3)], 1);

  await store.acknowledge(account, [{
    operationId: old.operationId, status: 'applied', record: record('profile', 'main', old.data, 2),
  }]);
  const { mutations: [updated], resetGeneration } = await store.claim(account);
  assert.equal(resetGeneration, 1);
  assert.notEqual(updated.operationId, old.operationId);
  assert.equal(updated.baseVersion, 3);
  assert.deepEqual(updated.data, { heightCm: 172 });
});

test('旧草案请求发起 AI 前先接收重置，新请求携当前代正常执行', async (t) => {
  const store = new AccountStore(newId());
  await store.setSession(undefined, account);
  const client = createClient({ api: new FitnessApi(endpoint), store, background: false });
  t.after(() => client.dispose());
  await client.initialize();
  await client.save('profile', 'main', { aiConsent: true });
  let aiCalls = 0;
  const marker = { resetGeneration: 1, resetCutoff: cutoff };
  t.mock.method(globalThis, 'fetch', async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/records?')) return Response.json({ records: [record('profile', 'main', { aiConsent: true })], ...marker });
    if (url.endsWith('/sync')) {
      const { mutations } = JSON.parse(String(init?.body)) as { mutations: Mutation[] };
      return Response.json({
        results: mutations.map(({ operationId, kind, id, data }) => ({ operationId, status: 'conflict', record: record(kind, id, data) })),
        ...marker,
      });
    }
    if (url.endsWith('/ai/tasks')) {
      aiCalls += 1;
      assert.equal(JSON.parse(String(init?.body)).resetGeneration, 1);
      return Response.json({ output: { new: true }, costCny: 0, wallet });
    }
    assert.fail(`Unexpected URL ${url}`);
  });
  await assert.rejects(client.runAI('plan', 'basic', { goal: '旧请求' }, 'old'), /数据已重置/);
  assert.equal(aiCalls, 0);
  const { output } = await client.runAI('plan', 'basic', { goal: '新请求' }, 'fresh');
  assert.deepEqual(output, { new: true });
  assert.equal(aiCalls, 1);
});
