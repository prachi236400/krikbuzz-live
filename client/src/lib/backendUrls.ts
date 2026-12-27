function normalizeApiBaseUrl(value: string, production: boolean): string {
  const configured = value.trim();
  if (!configured) return '';

  let url: URL;
  try {
    url = new URL(configured);
  } catch {
    throw new Error('VITE_API_BASE_URL must be an absolute backend origin.');
  }

  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash ||
    (production && url.protocol !== 'https:')
  ) {
    throw new Error('VITE_API_BASE_URL must be an HTTPS backend origin in production.');
  }
  return url.origin;
}

export function buildApiUrl(path: string, baseUrl: string): string {
  if (!baseUrl) return path;
  return new URL(path, `${baseUrl}/`).toString();
}

export function buildMatchWebSocketUrl(options: {
  configuredUrl: string;
  fallbackOrigin: string;
  matchId: string;
  since: number;
  production: boolean;
}): string {
  let url: URL;
  try {
    url = new URL(options.configuredUrl.trim() || options.fallbackOrigin);
  } catch {
    throw new Error('VITE_WS_URL must be an absolute WebSocket URL.');
  }

  if (options.configuredUrl.trim()) {
    if (
      !['ws:', 'wss:'].includes(url.protocol) ||
      url.pathname !== '/ws' ||
      url.search ||
      url.hash ||
      url.username ||
      url.password ||
      (options.production && url.protocol !== 'wss:')
    ) {
      throw new Error('VITE_WS_URL must be a WSS URL ending in /ws in production.');
    }
  } else {
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    url.pathname = '/ws';
    url.search = '';
    url.hash = '';
  }

  url.searchParams.set('matchId', options.matchId);
  url.searchParams.set('since', String(options.since));
  return url.toString();
}

export function getConfiguredApiBaseUrl(): string {
  const viteEnv: Partial<ImportMetaEnv> | undefined = import.meta.env;
  return normalizeApiBaseUrl(viteEnv?.VITE_API_BASE_URL ?? '', Boolean(viteEnv?.PROD));
}

export function getConfiguredWebSocketUrl(): string {
  const viteEnv: Partial<ImportMetaEnv> | undefined = import.meta.env;
  return viteEnv?.VITE_WS_URL ?? '';
}

export function isProductionBuild(): boolean {
  const viteEnv: Partial<ImportMetaEnv> | undefined = import.meta.env;
  return Boolean(viteEnv?.PROD);
}
