import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import test from 'node:test';
import { ApiError, FitnessApi } from '../src/core/api';
import type { RequestSession } from '../src/core/api';
import { newId } from '../src/core/ids';
import type { PurchaseCredit, WechatOrder } from '../src/core/types';
import { PurchaseService } from '../src/platform/purchases';
import type { PurchasesBridge } from '../src/platform/purchases';
import { WechatPayments } from '../src/platform/wechat-payments';
import type { WechatBridge } from '../src/platform/wechat-payments';
import { AccountStore } from '../src/storage/account-store';

const handle = { remove: async () => {} };
const active = (userId: string): RequestSession => ({
  session: { userId, token: newId(), phone: '+8613800000000' }, signal: new AbortController().signal,
});
const wallet = { giftCny: 10, paidCny: 8, autoPaidMeals: false };

test('StoreKit 服务端确认前保留未处理项，重启补验成功后完结', async () => {
  const auth = active('account-a');
  const receipt = { transactionId: '123456789', signedTransaction: 'test-fixture-jws' };
  const received: string[] = [];
  const finished: string[] = [];
  class PaymentsApi extends FitnessApi {
    override async verifyPurchase(session: RequestSession, signed: string): Promise<PurchaseCredit> {
      assert.equal(session.session.userId, 'account-a');
      received.push(signed);
      if (received.length === 1) throw new ApiError('NETWORK_ERROR', '模拟验单回复中断', 0, true);
      return { transactionId: receipt.transactionId, creditedCny: 8, wallet };
    }
  }
  const api = new PaymentsApi();
  const bridge: PurchasesBridge = {
    listProducts: async () => ({ products: [] }),
    purchase: async () => ({ status: 'approved', receipt }),
    unfinished: async ({ userId }) => ({ receipts: userId === auth.session.userId && !finished.length ? [receipt] : [] }),
    finish: async ({ userId, transactionId }) => { finished.push(`${userId}:${transactionId}`); },
    addListener: async () => handle,
  };
  const original = new PurchaseService(api, bridge);
  await assert.rejects(original.settle(auth, receipt), { code: 'NETWORK_ERROR' });
  assert.deepEqual(finished, []);

  const reopened = new PurchaseService(api, bridge);
  assert.deepEqual(await reopened.outstanding(active('account-b')), []);
  const [pending] = await reopened.outstanding(auth);
  const [left, right] = await Promise.all([reopened.settle(auth, pending), reopened.settle(auth, pending)]);
  assert.deepEqual(left, right);
  assert.deepEqual(received, [receipt.signedTransaction, receipt.signedTransaction]);
  assert.deepEqual(finished, [`${auth.session.userId}:${receipt.transactionId}`]);
  assert.deepEqual(await reopened.outstanding(auth), []);
});

test('微信掉线复用本机订单，取消回调也须向服务端核对最终结果', async () => {
  const auth = active('account-a');
  const other = active('account-b');
  const dbName = newId();
  const calls: string[] = [];
  const opened: string[] = [];
  const orderId = 'wechat-order';
  let paid = false;
  let userCancelled = false;

  class WechatApi extends FitnessApi {
    override async createWechatOrder(request: RequestSession, productId: string, requestId: string): Promise<WechatOrder> {
      assert.equal(request.session.userId, 'account-a');
      assert.equal(productId, 'catalog-sku');
      calls.push(requestId);
      if (calls.length === 1) throw new ApiError('NETWORK_ERROR', '模拟下单回复中断', 0, true);
      return {
        orderId, status: 'pending', creditedCny: 8, priceCny: 8,
        payment: { appId: 'wxfixture', partnerId: 'test', prepayId: 'fixture', packageValue: 'Sign=WXPay',
          nonceStr: 'fixture', timeStamp: '123', sign: 'test-signature' },
      };
    }

    override async wechatOrder(request: RequestSession, id: string): Promise<WechatOrder> {
      assert.equal(request.session.userId, 'account-a');
      assert.equal(id, orderId);
      return { orderId, status: paid ? 'paid' : 'pending', creditedCny: 8, priceCny: 8, ...(paid ? { wallet } : {}) };
    }
  }

  const api = new WechatApi();
  const bridge: WechatBridge = {
    status: async () => ({ configured: true, installed: true }),
    open: async ({ orderId: id }) => { opened.push(id); },
    lastReturn: async () => ({ orderId, cancelled: userCancelled }),
    addListener: async () => handle,
  };
  const db = new AccountStore(dbName);
  await db.setSession(undefined, auth.session);
  const initial = new WechatPayments(api, db, bridge);
  await assert.rejects(initial.purchase(auth, 'catalog-sku'), { code: 'NETWORK_ERROR' });
  await db.close();

  const restartedDb = new AccountStore(dbName);
  const restarted = new WechatPayments(api, restartedDb, bridge);
  assert.equal(await restarted.recover(auth, () => assert.fail('未付款的订单不应发布到账事件')), true);
  assert.deepEqual(calls, [calls[0], calls[0]]);
  assert.deepEqual(opened, []);

  const opening = await restarted.purchase(auth, 'catalog-sku');
  assert.equal(opening.outcome.status, 'pending');
  assert.equal(calls[2], calls[0]);
  assert.deepEqual(opened, [orderId]);

  userCancelled = true;
  assert.equal(await restarted.recover(auth, ({ outcome }) => assert.equal(outcome.status, 'cancelled')), true);
  await restartedDb.setSession(auth.session, other.session);
  assert.equal(await restarted.recover(other, () => assert.fail('其他账号不应收到订单事件')), false);
  await restartedDb.setSession(other.session, auth.session);
  paid = true;
  assert.equal(await restarted.recover(auth, (result) => {
    assert.deepEqual(result, { outcome: { status: 'credited', creditedCny: 8 }, wallet });
  }), false);
  assert.deepEqual(await restartedDb.wechatOrders(auth.session), []);
  await restartedDb.close();
});
