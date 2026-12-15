import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { FitnessApi } from '../src/core/api';
import { apiConfigurationElementId } from '../src/core/api-configuration';
import { createClient } from '../src/core/client';
import type { Mutation, Session } from '../src/core/types';
import { WechatPayments } from '../src/platform/wechat-payments';
import type { WechatBridge } from '../src/platform/wechat-payments';
import { AccountStore } from '../src/storage/account-store';

test('旧后端保留跑步待同步数据，身体记录照常上传，服务升级后可补传', async (t) => {
  const session = { userId: 'test-run-account', phone: '+8613800000001', token: 'test-run-sync' };
  const store = new AccountStore('run-sync-compatibility');
  t.after(() => store.close());
  await store.setSession(undefined, session);
  await store.save(session, [
    { kind: 'run', id: 'first', data: { distanceM: 1000 } },
    { kind: 'measurement', id: 'weight', data: { weightKg: 65 } },
  ]);
  const old = await store.claim(session, false);
  assert.deepEqual(old.mutations.map(item => item.kind), ['measurement']);
  const updated = await store.claim(session, true);
  assert.deepEqual(updated.mutations.map(item => item.kind).sort(), ['measurement', 'run']);
  assert.equal(updated.mutations.find(item => item.kind === 'measurement')?.operationId, old.mutations[0].operationId);
});

test('升级切换服务时，启动路径按原始地址隔离会话、离线记录、撤销和微信订单', async (t) => {
  const userId = 'same-user-id-on-both-services';
  const phone = '+8613800000000';
  const localSession = { userId, phone, token: 'local-token' };
  const localRevocation = { userId, phone, token: 'local-token-to-revoke' };
  const remoteSession = { userId, phone, token: 'team-token' };
  const legacy = new AccountStore();
  await legacy.setSession(undefined, localRevocation);
  await legacy.setSession(localRevocation, localSession, true);
  await legacy.save(localSession, [{ kind: 'measurement', id: 'queued-local', data: { weightKg: 71.5 } }]);
  const localOrder = await legacy.openWechatOrder(localSession, 'old-sku');
  await legacy.updateWechatOrder(localSession, localOrder, 'old-order-id', false);
  await legacy.close();

  let bundledUrl = 'https://fitness.example/team';
  const documentBefore = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { configurable: true, value: {
    getElementById: (id: string) => id === apiConfigurationElementId ? { textContent: JSON.stringify({ apiBaseUrl: bundledUrl }) } : null,
  } });
  t.after(() => {
    if (documentBefore) Object.defineProperty(globalThis, 'document', documentBefore);
    else Reflect.deleteProperty(globalThis, 'document');
  });

  const requests: { url: string; authorization: string | null; body: string }[] = [];
  t.mock.method(globalThis, 'fetch', async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const body = typeof init?.body === 'string' ? init.body : '';
    requests.push({ url, authorization: new Headers(init?.headers).get('authorization'), body });
    if (url.endsWith('/auth/verify')) return Response.json(remoteSession);
    if (url.endsWith('/health')) return Response.json({ status: 'ok', coachMode: 'live' });
    if (url.endsWith('/records?includeCoach=true&includeRuns=true')) return Response.json({ records: [] });
    if (url.endsWith('/wallet')) return Response.json({ giftCny: 10, paidCny: 0, autoPaidMeals: false });
    if (url.endsWith('/sync')) {
      const { mutations } = JSON.parse(body) as { mutations: Mutation[] };
      return Response.json({ results: mutations.map(({ operationId, kind, id, data, deleted, baseVersion }) => ({
        operationId, status: 'applied', record: { kind, id, data, deleted, version: baseVersion + 1 },
      })) });
    }
    assert.fail(`不应收到请求 ${url}`);
  });

  // Use the default API and store creation used by the production client singleton.
  const team = createClient({ background: true });
  t.after(() => team.dispose());
  await team.initialize();
  await team.sync();
  assert.equal(team.state.session, null);
  assert.equal(team.state.pending, 0);
  await team.verifySms(phone, 'team-challenge', '123456');
  assert.deepEqual(team.list('measurement'), []);
  await team.save('measurement', 'team-record', { weightKg: 72 });
  await team.sync();

  const teamApi = new FitnessApi();
  const teamStore = AccountStore.forEndpoint(teamApi.endpoint);
  t.after(() => teamStore.close());
  const wechat: WechatBridge = {
    status: async () => ({ configured: true, installed: true }),
    open: async () => assert.fail('新服务不得打开旧支付单'),
    lastReturn: async () => assert.fail('新服务没有需要恢复的微信订单'),
    addListener: async () => ({ remove: async () => {} }),
  };
  assert.equal(await new WechatPayments(teamApi, teamStore, wechat).recover({
    session: remoteSession, signal: new AbortController().signal,
  }, () => assert.fail('新服务不应恢复旧订单')), false);
  assert.deepEqual(await teamStore.revocations(), []);
  assert.ok(requests.some(({ url, authorization }) => url.endsWith('/team/api/v1/records?includeCoach=true&includeRuns=true') && authorization === 'Bearer team-token'));
  assert.ok(requests.some(({ url, body }) => url.endsWith('/team/api/v1/sync') && body.includes('team-record')));
  assert.ok(requests.every(({ url, authorization, body }) => url.startsWith('https://fitness.example/team/api/v1/') &&
    (!authorization || authorization === 'Bearer team-token') && !body.includes('queued-local') && !body.includes('old-order-id')));

  bundledUrl = 'https://FITNESS.example:443/team/api/v1///';
  const equivalent = createClient({ background: false });
  t.after(() => equivalent.dispose());
  await equivalent.initialize();
  assert.deepEqual(equivalent.state.session, remoteSession);
  assert.ok(equivalent.get('measurement', 'team-record'));
  assert.equal(equivalent.storageKey('draft'), team.storageKey('draft'));

  for (const url of ['https://fitness.example/other-team', 'https://other.example/team', 'http://127.0.0.1:8000']) {
    bundledUrl = url;
    const separate = createClient({ background: false });
    try {
      await separate.initialize();
      assert.equal(separate.state.session, null, url);
      assert.equal(separate.state.pending, 0, url);
      assert.notEqual(separate.storageKey('draft'), team.storageKey('draft'), url);
    } finally {
      await separate.dispose();
    }
  }

  bundledUrl = ' http://LOCALHOST:8000/api/v1/ ';
  const reopened = createClient({ background: false });
  t.after(() => reopened.dispose());
  await reopened.initialize();
  assert.deepEqual(reopened.state.session, localSession);
  assert.equal(reopened.state.pending, 1);
  assert.deepEqual(reopened.get('measurement', 'queued-local')?.data, { weightKg: 71.5 });
  assert.equal(reopened.storageKey('draft'), 'draft');
  const restored = new AccountStore();
  t.after(() => restored.close());
  assert.deepEqual(await restored.revocations(), [localRevocation satisfies Session]);
  assert.deepEqual(await restored.wechatOrders(localSession), [{ ...localOrder, orderId: 'old-order-id' }]);
});
