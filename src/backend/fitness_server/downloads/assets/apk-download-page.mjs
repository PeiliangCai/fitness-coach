import { downloadApk, openApkDownloads, readApkDownload } from './apk-download.mjs?v=1';

const panel = document.querySelector('.download-resume');
const start = panel.querySelector('[data-apk-start]');
const save = panel.querySelector('[data-apk-save]');
const progress = panel.querySelector('[data-apk-progress]');
const bar = progress.querySelector('progress');
const receivedText = progress.querySelector('[data-apk-received]');
const status = panel.querySelector('#apk-resume-status');

const artifact = {
  url: panel.dataset.apkUrl,
  digest: panel.dataset.apkDigest,
  bytes: Number(panel.dataset.apkBytes),
};
const messages = {
  storage: '浏览器无法保存下载进度。请使用上方的直接下载。',
  range: '原站暂未返回有效的下载分段。可以重试或使用上方的直接下载。',
  integrity: '安装包校验失败。请重新下载，或使用上方的直接下载。',
};

let received = 0;
let transfer;

function sizeLabel(bytes) {
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(2)} MiB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(0)} KiB`;
  return `${bytes} B`;
}

function showProgress(bytes) {
  received = bytes;
  progress.hidden = !bytes && !transfer;
  bar.value = bytes;
  const amount = `${sizeLabel(bytes)} / ${sizeLabel(artifact.bytes)}`;
  bar.setAttribute('aria-valuetext', amount);
  receivedText.textContent = amount;
}

function startLabel() {
  if (received === artifact.bytes) return '校验并保存';
  return received ? '继续断点下载' : '断点下载（原站）';
}

async function setup() {
  if (!globalThis.indexedDB || !globalThis.crypto?.subtle || !globalThis.URL?.createObjectURL ||
      typeof globalThis.AbortController !== 'function' || typeof globalThis.fetch !== 'function' ||
      !('download' in save) || !/^[a-f0-9]{64}$/.test(artifact.digest) ||
      !Number.isSafeInteger(artifact.bytes) || artifact.bytes < 1 || artifact.bytes > 512 * 1024 ** 2) return;

  const database = await openApkDownloads();
  const saved = await readApkDownload(database, artifact);
  bar.max = artifact.bytes;
  showProgress(saved.received);
  start.textContent = startLabel();
  if (received) status.textContent = '已保留下载进度。';
  panel.hidden = false;

  window.addEventListener('pagehide', () => transfer?.abort());
  start.addEventListener('click', async () => {
    if (transfer) {
      transfer.abort();
      return;
    }
    transfer = new AbortController();
    start.textContent = '暂停下载';
    status.textContent = '正在下载安装包。';
    showProgress(received);

    try {
      const apk = await downloadApk(database, artifact, {
        signal: transfer.signal,
        onProgress: showProgress,
        onVerifying() {
          start.disabled = true;
          status.textContent = '正在校验安装包。';
        },
      });
      save.href = URL.createObjectURL(apk);
      save.hidden = false;
      if (document.activeElement === document.body || document.activeElement === start) save.focus();
      start.hidden = true;
      status.textContent = '安装包已校验，请保存到手机。';
    } catch (error) {
      if (error?.code === 'integrity') showProgress(0);
      if (error?.code === 'storage') start.hidden = true;
      status.textContent = transfer.signal.aborted ? '下载已暂停，可继续。'
        : messages[error?.code] || '下载中断，可继续下载或使用上方的直接下载。';
    } finally {
      transfer = undefined;
      start.disabled = false;
      start.textContent = startLabel();
    }
  });
}

void setup().catch(() => {});
