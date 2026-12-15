import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import {
  APK_RANGE_BYTES, downloadApk, openApkDownloads, readApkDownload,
} from '../../backend/fitness_server/downloads/assets/apk-download.mjs';

function fixture(byte = 28) {
  const content = Buffer.alloc(APK_RANGE_BYTES * 2 + 19, byte);
  const digest = createHash('sha256').update(content).digest('hex');
  return { content, artifact: { bytes: content.length, digest, url: `/api/v1/updates/android/packages/${digest}.apk` } };
}

function rangeResponse(content, options, changes = {}) {
  const [, from, to] = options.headers.Range.match(/^bytes=(\d+)-(\d+)$/).map(Number);
  const headers = {
    'Content-Range': `bytes ${from}-${to}/${content.length}`,
    'Content-Length': String(to - from + 1),
    ETag: options.headers['If-Range'],
  };
  return new Response(changes.body ?? content.subarray(from, to + 1), {
    status: changes.status ?? 206, headers: { ...headers, ...changes.headers },
  });
}

test('浏览器重开仅恢复已提交的连续分段，点击后发非零 Range 并校验整包', async () => {
  const { content, artifact } = fixture();
  const indexedDB = new IDBFactory();
  const first = await openApkDownloads(indexedDB);
  const initial = [];
  await assert.rejects(downloadApk(first, artifact, {
    fetchRange: async (url, options) => {
      assert.equal(url, artifact.url);
      assert.equal(options.redirect, 'error');
      initial.push(options.headers.Range);
      if (initial.length === 2) throw new TypeError('Network disconnected');
      return rangeResponse(content, options);
    },
  }), /Network disconnected/);
  first.close();

  const reopened = await openApkDownloads(indexedDB);
  const saved = await readApkDownload(reopened, artifact);
  assert.equal(saved.received, APK_RANGE_BYTES);
  assert.equal(saved.chunks.length, 1);
  assert.equal((await readApkDownload(reopened, fixture(11).artifact)).received, 0);
  assert.equal((await readApkDownload(reopened, { ...artifact, bytes: artifact.bytes + 1 })).received, 0);

  const resumed = [];
  const progress = [];
  const file = await downloadApk(reopened, artifact, {
    fetchRange: async (_, options) => {
      resumed.push(options.headers.Range);
      return rangeResponse(content, options);
    },
    onProgress: (received) => progress.push(received),
  });
  assert.deepEqual(resumed, initial.slice(1).concat(`bytes=${APK_RANGE_BYTES * 2}-${content.length - 1}`));
  assert.deepEqual(progress, [APK_RANGE_BYTES, APK_RANGE_BYTES * 2, content.length]);
  assert.equal(file.type, 'application/vnd.android.package-archive');
  assert.deepEqual(Buffer.from(await file.arrayBuffer()), content);
  reopened.close();
});

test('200、异常 206 或短响应都保留已有前缀，不提交新分段', async () => {
  const { content, artifact } = fixture();
  const database = await openApkDownloads(new IDBFactory());
  const controller = new AbortController();
  await assert.rejects(downloadApk(database, artifact, {
    signal: controller.signal,
    onProgress(received) {
      if (received) controller.abort();
    },
    fetchRange: async (_, options) => rangeResponse(content, options),
  }), { name: 'AbortError' });

  const badResponses = [
    { status: 200 },
    { headers: { 'Content-Range': `bytes 0-${APK_RANGE_BYTES - 1}/${content.length}` } },
    { headers: { 'Content-Length': '8' } },
    { headers: { 'Content-Encoding': 'gzip' } },
    { headers: { ETag: `"${'0'.repeat(64)}"` } },
    { body: Buffer.alloc(8) },
  ];
  for (const changes of badResponses) {
    await assert.rejects(downloadApk(database, artifact, {
      fetchRange: async (_, options) => rangeResponse(content, options, changes),
    }), { code: 'range' });
    assert.equal((await readApkDownload(database, artifact)).received, APK_RANGE_BYTES);
  }
  database.close();
});

test('整包摘要错误时清除该摘要的无效缓存，重下之前不返回安装文件', async () => {
  const { content, artifact } = fixture();
  const database = await openApkDownloads(new IDBFactory());
  const corrupted = Buffer.from(content);
  corrupted[123] ^= 1;
  await assert.rejects(downloadApk(database, artifact, {
    fetchRange: async (_, options) => rangeResponse(corrupted, options),
  }), { code: 'integrity' });
  assert.equal((await readApkDownload(database, artifact)).received, 0);
  const restored = await downloadApk(database, artifact, {
    fetchRange: async (_, options) => rangeResponse(content, options),
  });
  assert.deepEqual(Buffer.from(await restored.arrayBuffer()), content);
  database.close();
});

test('存储不可用时报告失败，用户仍可选择普通下载入口', async () => {
  const { artifact } = fixture();
  const database = await openApkDownloads(new IDBFactory());
  database.close();
  await assert.rejects(downloadApk(database, artifact, {
    fetchRange: async () => assert.fail('Unavailable storage must fail before transferring data'),
  }), { code: 'storage' });
});
