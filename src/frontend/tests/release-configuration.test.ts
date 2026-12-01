import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'vite';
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
