export const apiConfigurationElementId = 'fitness-api-configuration';

export function configuredApiBaseUrl(input: string): string {
  const value = input.trim();
  if (!value) return '';
  try {
    if (!/^https?:\/\//i.test(value)) throw new Error();
    const url = new URL(value);
    if (!url.hostname || url.username || url.password || url.search || url.hash || url.port === '0') throw new Error();
    const path = url.pathname.replace(/\/+$/, '');
    return `${url.origin}${path.endsWith('/api/v1') ? path : `${path}/api/v1`}`;
  } catch {
    throw new Error('VITE_API_BASE_URL 必须为完整的 HTTP 或 HTTPS 地址，且不能包含用户名、查询参数或片段。');
  }
}

export function bundledApiBaseUrl(): string {
  if (typeof document === 'undefined') return '';
  const text = document.getElementById(apiConfigurationElementId)?.textContent;
  try {
    const config: unknown = JSON.parse(text ?? '{}');
    if (config && typeof config === 'object' && 'apiBaseUrl' in config && typeof config.apiBaseUrl === 'string') {
      return config.apiBaseUrl;
    }
  } catch {
    // Without a configured URL, development Web builds use the same-origin proxy.
  }
  return '';
}
