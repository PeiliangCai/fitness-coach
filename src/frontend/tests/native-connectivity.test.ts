import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import type { TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { FitnessApi } from '../src/core/api';
import { createClient, newId } from '../src/core/client';
import type { Mutation, Session } from '../src/core/types';
import { AccountStore } from '../src/storage/account-store';

async function until(ready: () => boolean, description: string): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (!ready()) {
    assert.ok(Date.now() < deadline, description);
    await delay(20);
  }
}

async function nativeClient(t: TestContext, hint: boolean, serverAvailable: () => boolean = () => true) {
  const session: Session = { userId: 'account', phone: '+8613800000000', token: 'session-token' };
  const store = new AccountStore(newId());
  await store.setSession(undefined, session);
  await store.save(session, [{ kind: 'workout', id: 'exercise', data: { repetitions: 10 } }]);

  let checks = 0;
  const server = createServer(async (request, response) => {
    if (request.url === '/api/v1/health') {
      assert.equal(request.headers.authorization, undefined);
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify({ status: 'ok', coachMode: 'fixed' }));
      return;
    }
    assert.equal(request.headers.authorization, `Bearer ${session.token}`);
    if (request.url === '/api/v1/records') {
      checks += 1;
      if (!serverAvailable()) {
        request.socket.destroy();
        return;
      }
    }
    response.setHeader('Content-Type', 'application/json');
    switch (request.url) {
      case '/api/v1/records':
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

  return { client, checkCount: () => checks };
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

test('原生传输失败进入退避，继续写入本机也不会提前重试', async (t) => {
  let serverAvailable = false;
  const { client, checkCount } = await nativeClient(t, true, () => serverAvailable);
  await client.initialize();
  await until(() => !client.state.syncing && !client.state.online && Boolean(client.state.syncError), '应依据请求失败显示离线');
  await client.save('workout', 'exercise', { repetitions: 11 });
  await delay(400);
  assert.equal(checkCount(), 1);
  assert.equal(client.state.pending, 1);

  serverAvailable = true;
  await until(() => !client.state.syncing && client.state.online && client.state.pending === 0, '退避后应自动续传');
  assert.equal(checkCount(), 2);
  assert.equal(client.state.syncError, null);
});
