function parseUrl(name, value) {
  try {
    return new URL(value);
  } catch {
    throw new Error(`${name} must be an absolute URL.`);
  }
}

const apiValue = process.env.VITE_API_BASE_URL?.trim() ?? '';
const wsValue = process.env.VITE_WS_URL?.trim() ?? '';
if (!apiValue) throw new Error('VITE_API_BASE_URL is required for a Vercel deployment.');
if (!wsValue) throw new Error('VITE_WS_URL is required for a Vercel deployment.');

const apiUrl = parseUrl('VITE_API_BASE_URL', apiValue);
if (
  apiUrl.protocol !== 'https:' ||
  apiUrl.origin !== apiValue ||
  apiUrl.username ||
  apiUrl.password
) {
  throw new Error('VITE_API_BASE_URL must be an HTTPS origin without a path or credentials.');
}

const wsUrl = parseUrl('VITE_WS_URL', wsValue);
if (
  wsUrl.protocol !== 'wss:' ||
  wsUrl.pathname !== '/ws' ||
  wsUrl.search ||
  wsUrl.hash ||
  wsUrl.username ||
  wsUrl.password
) {
  throw new Error('VITE_WS_URL must be a WSS URL ending in /ws without query or credentials.');
}
