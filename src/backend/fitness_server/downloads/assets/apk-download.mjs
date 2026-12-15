const DATABASE = 'fitness-coach-apk-downloads';
const STORE = 'ranges';
export const APK_RANGE_BYTES = 256 * 1024;

class ApkDownloadError extends Error {
  constructor(code, cause) {
    super(code, { cause });
    this.code = code;
  }
}

export function openApkDownloads(indexedDB = globalThis.indexedDB) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(STORE, { keyPath: ['key', 'offset'] });
    };
    request.onblocked = () => reject(new ApkDownloadError('storage'));
    request.onerror = () => reject(new ApkDownloadError('storage', request.error));
    request.onsuccess = () => {
      const database = request.result;
      database.onversionchange = () => database.close();
      resolve(database);
    };
  });
}

function transaction(database, mode, operation) {
  return new Promise((resolve, reject) => {
    try {
      const change = database.transaction(STORE, mode);
      const request = operation(change.objectStore(STORE));
      change.oncomplete = () => resolve(request.result);
      change.onabort = () => reject(new ApkDownloadError('storage', change.error));
    } catch (error) {
      reject(new ApkDownloadError('storage', error));
    }
  });
}

function artifactKey(artifact) {
  return `${artifact.digest}:${artifact.bytes}`;
}

function artifactRange(artifact) {
  const key = artifactKey(artifact);
  return IDBKeyRange.bound([key, 0], [key, artifact.bytes - 1]);
}

function partLength(artifact, offset) {
  return Math.min(APK_RANGE_BYTES, artifact.bytes - offset);
}

export async function readApkDownload(database, artifact) {
  const records = await transaction(database, 'readonly', (ranges) => ranges.getAll(artifactRange(artifact)));
  const chunks = [];
  let received = 0;
  for (const { offset, chunk } of records) {
    if (offset !== received || !(chunk instanceof Blob) || chunk.size !== partLength(artifact, offset)) break;
    chunks.push(chunk);
    received += chunk.size;
  }
  return { chunks, received };
}

async function readPart(artifact, offset, signal, fetchRange) {
  const bytes = partLength(artifact, offset);
  const end = offset + bytes - 1;
  const etag = `"${artifact.digest}"`;
  const response = await fetchRange(artifact.url, {
    signal,
    mode: 'same-origin',
    redirect: 'error',
    cache: 'no-store',
    headers: { Range: `bytes=${offset}-${end}`, 'If-Range': etag },
  });
  const encoding = response.headers.get('content-encoding');
  if (response.status !== 206 || response.headers.get('etag') !== etag ||
      response.headers.get('content-range') !== `bytes ${offset}-${end}/${artifact.bytes}` ||
      response.headers.get('content-length') !== String(bytes) ||
      (encoding !== null && encoding.toLowerCase() !== 'identity')) {
    void response.body?.cancel().catch(() => {});
    throw new ApkDownloadError(response.status >= 500 ? 'network' : 'range');
  }
  const chunk = await response.blob();
  if (chunk.size !== bytes) throw new ApkDownloadError('range');
  return chunk;
}

export async function downloadApk(database, artifact, {
  signal, onProgress = () => {}, onVerifying = () => {}, fetchRange = globalThis.fetch,
} = {}) {
  const { chunks, received } = await readApkDownload(database, artifact);
  const key = artifactKey(artifact);
  onProgress(received);
  for (let offset = received; offset < artifact.bytes;) {
    if (signal?.aborted) throw new DOMException('Download paused', 'AbortError');
    const chunk = await readPart(artifact, offset, signal, fetchRange);
    await transaction(database, 'readwrite', (ranges) => ranges.put({ key, offset, chunk }));
    chunks.push(chunk);
    offset += chunk.size;
    onProgress(offset);
  }

  if (signal?.aborted) throw new DOMException('Download paused', 'AbortError');
  onVerifying();
  const apk = new Blob(chunks, { type: 'application/vnd.android.package-archive' });
  const digest = await crypto.subtle.digest('SHA-256', await apk.arrayBuffer());
  const hex = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
  if (hex !== artifact.digest) {
    await transaction(database, 'readwrite', (ranges) => ranges.delete(artifactRange(artifact)));
    throw new ApkDownloadError('integrity');
  }
  return apk;
}
