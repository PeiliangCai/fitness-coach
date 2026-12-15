import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { build, resolveConfig } from 'vite';
import { apiConfigurationElementId, configuredApiBaseUrl } from '../src/core/api-configuration';

test('构建地址统一为 API v1，保留本机调试用途并拒绝异常地址', () => {
  assert.equal(configuredApiBaseUrl(' https://fitness.example/ '), 'https://fitness.example/api/v1');
  assert.equal(configuredApiBaseUrl('https://fitness.example/team/api/v1'), 'https://fitness.example/team/api/v1');
  assert.equal(configuredApiBaseUrl('http://localhost:8000'), 'http://localhost:8000/api/v1');
  assert.equal(configuredApiBaseUrl(''), '');
  for (const address of ['ftp://fitness.example', 'https://fitness.example:0', 'https://admin:pw@fitness.example',
    'https://fitness.example/?q=value', 'https://fitness.example/#top']) {
    assert.throws(() => configuredApiBaseUrl(address));
  }
});

test('Vite 将实际客户端读取的 API 地址嵌入构建页面', async () => {
  const previous = process.env.VITE_API_BASE_URL;
  process.env.VITE_API_BASE_URL = 'https://fitness.example/team';
  try {
    const result = await build({ logLevel: 'silent', build: { write: false } });
    assert.ok('output' in result);
    const index = result.output.find((asset) => asset.fileName === 'index.html');
    assert.ok(index?.type === 'asset');
    const configuration = String(index.source).match(new RegExp(`<script id="${apiConfigurationElementId}" type="application/json">([^<]+)</script>`));
    assert.ok(configuration);
    assert.deepEqual(JSON.parse(configuration[1]), { apiBaseUrl: 'https://fitness.example/team/api/v1' });
  } finally {
    if (previous === undefined) delete process.env.VITE_API_BASE_URL;
    else process.env.VITE_API_BASE_URL = previous;
  }
});

test('无原生更新器的反馈页号默认 38，并可随构建覆盖', async () => {
  const previous = process.env.VITE_FEEDBACK_PAGE_VERSION;
  const pageVersionKey = 'import.meta.env.VITE_FEEDBACK_PAGE_VERSION';
  try {
    delete process.env.VITE_FEEDBACK_PAGE_VERSION;
    const standard = await resolveConfig({}, 'build', 'production');
    assert.equal(standard.define?.[pageVersionKey], JSON.stringify('38'));

    process.env.VITE_FEEDBACK_PAGE_VERSION = '39';
    const override = await resolveConfig({}, 'build', 'production');
    assert.equal(override.define?.[pageVersionKey], JSON.stringify('39'));
  } finally {
    if (previous === undefined) delete process.env.VITE_FEEDBACK_PAGE_VERSION;
    else process.env.VITE_FEEDBACK_PAGE_VERSION = previous;
  }
});

test('Android 日常版 1.17 的构建号为 18，内置页面 38', () => {
  const gradle = readFileSync(new URL('../android/app/build.gradle', import.meta.url), 'utf8');
  assert.match(gradle, /^\s*versionCode 18\s*$/m);
  assert.match(gradle, /^\s*versionName "1\.17"\s*$/m);
  assert.match(gradle, /buildConfigField 'int', 'BUILTIN_WEB_VERSION', '38'/);
});
