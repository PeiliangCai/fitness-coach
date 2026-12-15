import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { setImmediate as flushIo } from 'node:timers/promises';
import { FitnessApi } from '../src/core/api';
import { createClient, newId } from '../src/core/client';
import type { Mutation, Session } from '../src/core/types';
import { AccountStore } from '../src/storage/account-store';

async function until(ready: () => boolean, description: string): Promise<void> {
  const deadline = performance.now() + 5_000;
  while (!ready()) {
    assert.ok(performance.now() < deadline, description);
    await flushIo();
  }
}

async function nativeClient(t: TestContext, hint: boolean, serverAvailable: () => boolean = () => true,
  healthAvailable: () => boolean = () => true) {
  const session: Session = { userId: 'account', phone: '+8613800000000', token: 'session-token' };
  const store = new AccountStore(newId());
  await store.setSession(undefined, session);
  await store.save(session, [{ kind: 'workout', id: 'exercise', data: { repetitions: 10 } }]);

  let checks = 0;
  let probes = 0;
  const server = createServer(async (request, response) => {
    if (request.url === '/api/v1/health') {
      probes += 1;
      assert.equal(request.method, 'GET');
      assert.equal(request.headers.authorization, undefined);
      if (!healthAvailable()) {
        response.writeHead(503).end();
        return;
      }
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify({ status: 'ok', coachMode: 'fixed' }));
      return;
    }
    assert.equal(request.headers.authorization, `Bearer ${session.token}`);
    if (request.url === '/api/v1/records?includeCoach=true&includeRuns=true') {
      checks += 1;
      if (!serverAvailable()) {
        request.socket.destroy();
        return;
      }
    }
    response.setHeader('Content-Type', 'application/json');
    switch (request.url) {
      case '/api/v1/records?includeCoach=true&includeRuns=true':
        response.end(JSON.stringify({ records: [] }));
        break;
      case '/api/v1/sync': {
        const chunks: Buffer[] = [];
        for await (const chunk of request) chunks.push(chunk);
        const { mutations } = JSON.parse(Buffer.concat(chunks).toString()) as { mutations: Mutation[] };
        response.end(JSON.stringify({ results: mutations.map(({ operationId, kind, id, data, deleted, baseVersion }) => ({
          operationId, status: 'applied', record: { kind, id, data, deleted, version: baseVersion + 1 },
        })) }));
        break;
      }
      case '/api/v1/wallet':
        response.end(JSON.stringify({ giftCny: 10, paidCny: 0, autoPaidMeals: false }));
        break;
      default:
        response.writeHead(404).end();
    }
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const api = new FitnessApi(`http://127.0.0.1:${address.port}`);
  const client = createClient({ api, store, background: true, native: true, online: () => hint });
  t.after(async () => {
    await client.dispose();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  return { client, checkCount: () => checks, probeCount: () => probes };
}

test('原生未验证公网时，可通过局域网 API 自动清空本机同步队列', async (t) => {
  const { client, checkCount } = await nativeClient(t, false);
  assert.equal(client.state.online, false);
  await client.initialize();
  await until(() => !client.state.syncing && client.get('workout', 'exercise')?.version === 1, '训练记录应补传');
  await until(() => client.state.coachMode === 'fixed', '应读取可选教练服务状态');
  assert.equal(checkCount(), 1);
  assert.equal(client.state.online, true);
  assert.equal(client.state.pending, 0);
});

test('原生传输失败保留设备网络状态，继续写入本机也不会提前请求', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000 });
  t.mock.method(Math, 'random', () => 0);
  let serverAvailable = false;
  let healthAvailable = true;
  const { client, checkCount, probeCount } = await nativeClient(t, true, () => serverAvailable, () => healthAvailable);
  await client.initialize();
  await until(() => probeCount() === 1 && !client.state.checkingConnection, '应完成首次健康检查');
  t.mock.timers.tick(0);
  await until(() => !client.state.syncing && client.state.serviceStatus === 'unavailable' && Boolean(client.state.syncError), '应显示服务暂不可用');
  assert.equal(client.state.online, true);
  healthAvailable = false;
  await client.save('workout', 'exercise', { repetitions: 11 });
  t.mock.timers.tick(1_999);
  await flushIo();
  assert.equal(probeCount(), 1);
  assert.equal(client.state.checkingConnection, false);
  assert.equal(checkCount(), 1);
  assert.equal(client.state.pending, 1);
  t.mock.timers.tick(1);
  await until(() => probeCount() === 2 && !client.state.checkingConnection, '退避后应尝试健康检查');
  assert.equal(checkCount(), 1);
  assert.equal(client.state.serviceStatus, 'unavailable');

  serverAvailable = true;
  healthAvailable = true;
  t.mock.timers.tick(3_999);
  await flushIo();
  assert.equal(probeCount(), 2);
  assert.equal(client.state.checkingConnection, false);
  assert.equal(checkCount(), 1);
  assert.equal(client.state.pending, 1);
  t.mock.timers.tick(1);
  await until(() => probeCount() === 3 && !client.state.checkingConnection &&
    client.state.serviceStatus === 'available', '服务恢复后应通过健康检查');
  t.mock.timers.tick(0);
  await until(() => !client.state.syncing && client.state.serviceStatus === 'available' && client.state.pending === 0, '退避后应自动续传');
  assert.equal(checkCount(), 2);
  const workout = client.get<{ repetitions: number }>('workout', 'exercise');
  assert.equal(workout?.version, 1);
  assert.equal(workout?.data?.repetitions, 11);
  assert.equal(client.state.syncError, null);
});

test('旧健康响应不能覆盖网络切换或更新请求的状态，HTTP 429 保持服务可达', async (t) => {
  const api = new FitnessApi('https://fitness.example/api/v1');
  const reached: boolean[] = [];
  api.observeReachability((value) => reached.push(value));
  let release: ((response: Response) => void) | undefined;
  const held = new Promise<Response>((resolve) => { release = resolve; });
  t.mock.method(globalThis, 'fetch', (url: string) => {
    if (url.endsWith('/health')) return held;
    return Promise.resolve(Response.json({ code: 'SMS_RATE_LIMITED', message: '请稍后再试。', retryable: true }, {
      status: 429, headers: { 'Retry-After': '9' },
    }));
  });
  const oldProbe = api.getCoachMode();
  api.invalidateReachability();
  release?.(Response.json({ status: 'down' }, { status: 503 }));
  await assert.rejects(oldProbe, { status: 503 });
  assert.deepEqual(reached, []);
  await assert.rejects(api.requestSms('+8613800000000'), { status: 429, retryAfterMs: 9_000 });
  assert.deepEqual(reached, [true]);
});
