import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { ApiError, FitnessApi, type RequestSession } from '../src/core/api';
import { createClient, newId } from '../src/core/client';
import { feedbackContext, type FeedbackReport } from '../src/core/feedback';
import type { Mutation, Session } from '../src/core/types';
import { feedbackAvailable } from '../src/features/feedback/feedbackPresentation';
import { AccountStore } from '../src/storage/account-store';
import { FeedbackStore } from '../src/storage/feedback-store';

const receiptTime = '2026-12-03T01:00:00.000Z';
const firstAccount = { userId: 'feedback-first', token: 'feedback-first-token', phone: '+8619800000001' };
const secondAccount = { userId: 'feedback-second', token: 'feedback-second-token', phone: '+8619800000002' };

test('反馈渠道和上下文字段只使用允许值', () => {
  assert.equal(feedbackAvailable(false, undefined, false, 'https://fitness.example/api/v1'), false);
  assert.equal(feedbackAvailable(false, undefined, false, 'https://localhost.fitness.example/api/v1'), false);
  assert.equal(feedbackAvailable(false, undefined, false, 'http://localhost:8000/api/v1'), true);
  assert.equal(feedbackAvailable(false, undefined, false, 'http://[::1]:8000/api/v1'), true);
  assert.equal(feedbackAvailable(true, undefined, false, ''), true);
  assert.equal(feedbackAvailable(false, 'true', false, ''), true);
  assert.equal(feedbackAvailable(false, undefined, true, ''), true);
  assert.equal(feedbackAvailable(false, 'false', false, 'http://localhost:8000/api/v1'), false);

  const context = feedbackContext({
    page: 'coach', activity: 'nutrition_draft', appVersion: '1.4', pageVersion: '12', online: false,
    errorReferences: ['body-weight-62', 'ABCDEF123456', 'token', 'ABCDEF123456', '123456ABCDEF'],
  });
  assert.deepEqual(context, {
    page: 'coach', activity: 'nutrition_draft', appVersion: '1.4', pageVersion: 12, online: false,
    errorReferences: ['ABCDEF123456', '123456ABCDEF'],
  });
  assert.deepEqual(feedbackContext({
    page: 'training', activity: '本人训练名称', appVersion: '1.4-beta', pageVersion: '', online: true, errorReferences: [],
  }), { page: 'training', activity: 'idle', appVersion: null, pageVersion: null, online: true, errorReferences: [] });
});

test('近期排查号去重，按服务和账号隔离，过期后排除', () => {
  const values = new Map<string, string>();
  const storage = () => ({
    getItem: (name: string) => values.get(name) ?? null,
    setItem: (name: string, value: string) => { values.set(name, value); },
  }) as Storage;
  const place = new FeedbackStore('feedback-test-endpoint-1', storage);
  const other = new FeedbackStore('feedback-test-endpoint-2', storage);
  const removed = '000000000000';
  const references = ['000000000001', '000000000002', '000000000003', '000000000004', '000000000005'];
  for (const reference of [removed, ...references]) place.rememberReference('a', reference, 100);
  place.rememberReference('a', '正文（排查号：ABCDEF123456）', 100);
  place.rememberReference('a', references[0], 101);
  const mostRecentFirst = [references[0], ...references.slice(1).reverse()];
  assert.deepEqual(place.recentReferences('a', 101), mostRecentFirst);
  assert.deepEqual(place.recentReferences('b', 101), []);
  assert.deepEqual(other.recentReferences('a', 101), []);
  assert.deepEqual(new FeedbackStore('feedback-test-endpoint-1', storage).recentReferences('a', 101), mostRecentFirst);
  assert.deepEqual(place.recentReferences('a', 101 + 7 * 24 * 60 * 60_000), []);
});

class FeedbackApi extends FitnessApi {
  attempted: FeedbackReport[] = [];

  override async verifySms(phone: string): Promise<Session> {
    return phone === firstAccount.phone ? firstAccount : secondAccount;
  }

  override async logout(): Promise<void> {}

  override async records() {
    return { records: [] };
  }

  override async sync(_auth: RequestSession, mutations: Mutation[]) {
    return { results: mutations.map(({ id, kind, data, deleted, operationId }) => ({
      operationId, status: 'applied' as const, record: { id, kind, data, deleted, version: 1 },
    })) };
  }

  override async runAI<T>(): Promise<never> {
    throw new ApiError('AI_OUTPUT_INVALID', '合成内部原文（排查号：ABCDEF123456）', 502);
  }

  override async sendFeedback(auth: RequestSession, report: FeedbackReport) {
    assert.equal(auth.session.userId, firstAccount.userId);
    this.attempted.push(structuredClone(report));
    if (this.attempted.length === 1) throw new ApiError('NETWORK_ERROR', '回执丢失', 0, true);
    return { reportId: report.reportId, receivedAt: receiptTime };
  }
}

test('显式确认的反馈可离线保存，重开、切号和重试保持分区与原始内容', async (t) => {
  const api = new FeedbackApi('https://feedback.example');
  const storeName = 'feedback-test-' + newId();
  const store = new AccountStore(storeName);
  const initial = createClient({ api, store, background: false, online: () => false });
  initial.setFeedbackEnabled(true);
  await initial.verifySms(firstAccount.phone, 'challenge', '000000');
  const report: FeedbackReport = {
    reportId: newId(), description: '内测反馈示例',
    context: feedbackContext({ page: 'training', activity: 'training_rest', online: false, errorReferences: [] }),
  };
  await initial.queueFeedback(firstAccount.userId, report);
  await assert.rejects(initial.sendFeedback(firstAccount.userId, report), { code: 'OFFLINE' });
  await initial.dispose();
  assert.equal(api.attempted.length, 0);

  const reopened = createClient({ api, store: new AccountStore(storeName), background: false });
  t.after(() => reopened.dispose());
  reopened.setFeedbackEnabled(true);
  await reopened.initialize();
  assert.deepEqual(await reopened.pendingFeedback(firstAccount.userId), [report]);
  await reopened.verifySms(secondAccount.phone, 'challenge', '000000');
  assert.deepEqual(await reopened.pendingFeedback(secondAccount.userId), []);
  await assert.rejects(reopened.sendFeedback(firstAccount.userId, report), { message: '当前登录账号已变更。' });
  await reopened.verifySms(firstAccount.phone, 'challenge', '000000');
  await assert.rejects(reopened.sendFeedback(firstAccount.userId, report), { code: 'NETWORK_ERROR' });
  assert.deepEqual(await reopened.pendingFeedback(firstAccount.userId), [report]);
  await reopened.sendFeedback(firstAccount.userId, report);
  assert.deepEqual(api.attempted, [report, report]);
  assert.deepEqual(await reopened.pendingFeedback(firstAccount.userId), []);
});

test('AI 失败的匿名排查号只提供给发生错误时的账号', async (t) => {
  const api = new FeedbackApi('https://coach-feedback.example');
  const client = createClient({ api, background: false });
  t.after(() => client.dispose());
  await client.verifySms(firstAccount.phone, 'challenge', '000000');
  await client.save('profile', 'main', { aiConsent: true });
  await assert.rejects(client.runAI('chat', 'basic', { message: '示例' }), { code: 'AI_OUTPUT_INVALID' });
  client.setFeedbackEnabled(true);
  assert.deepEqual(client.feedbackReferences(firstAccount.userId), []);
  await assert.rejects(client.runAI('chat', 'basic', { message: '示例' }), { code: 'AI_OUTPUT_INVALID' });
  assert.deepEqual(client.feedbackReferences(firstAccount.userId), ['ABCDEF123456']);
  await client.verifySms(secondAccount.phone, 'challenge', '000000');
  assert.deepEqual(client.feedbackReferences(firstAccount.userId), []);
  assert.deepEqual(client.feedbackReferences(secondAccount.userId), []);
});

test('反馈 API 使用已有登录会话并校对回执 UUID', async (t) => {
  const api = new FitnessApi('https://feedback-transport.example/');
  const report: FeedbackReport = {
    reportId: newId(), description: '仅手打文字',
    context: feedbackContext({ page: 'coach', online: true, errorReferences: [] }),
  };
  const auth = { session: firstAccount, signal: new AbortController().signal };
  let responseId = report.reportId;
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    assert.equal(url, 'https://feedback-transport.example/api/v1/feedback/reports');
    assert.equal(options.method, 'POST');
    assert.equal(new Headers(options.headers).get('authorization'), 'Bearer ' + firstAccount.token);
    assert.deepEqual(JSON.parse(String(options.body)), report);
    return Response.json({ reportId: responseId, receivedAt: receiptTime });
  });
  assert.deepEqual(await api.sendFeedback(auth, report), { reportId: report.reportId, receivedAt: receiptTime });
  responseId = newId();
  await assert.rejects(api.sendFeedback(auth, report), { code: 'INVALID_RESPONSE' });
});
