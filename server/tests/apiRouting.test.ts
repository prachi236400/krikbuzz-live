import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { describe, it } from 'node:test';
import { api } from '../../client/src/lib/api.js';
import { buildApiUrl, buildMatchWebSocketUrl } from '../../client/src/lib/backendUrls.js';
import { createProxyTargets } from '../../client/vite.config.js';

describe('frontend API routing', () => {
  it('uses the configured server port for both Vite proxies', () => {
    assert.deepEqual(createProxyTargets('4010'), {
      api: 'http://127.0.0.1:4010',
      websocket: 'ws://127.0.0.1:4010',
    });
    assert.deepEqual(createProxyTargets(undefined), {
      api: 'http://127.0.0.1:4000',
      websocket: 'ws://127.0.0.1:4000',
    });
  });

  it('requests the backend registered paths for scorecard and innings summaries', async () => {
    const originalFetch = globalThis.fetch;
    const requestedPaths: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      requestedPaths.push(String(input));
      return new Response('{}', {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;

    try {
      await api.getMatches();
      await api.getBalls('demo', 0);
      await api.getInningsSummaries('demo');
      assert.deepEqual(requestedPaths, [
        '/api/matches',
        '/api/matches/demo/balls?since=0',
        '/api/matches/demo/innings-summaries',
      ]);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('builds direct Render API and secure WebSocket URLs for a separate Vercel frontend', () => {
    assert.equal(
      buildApiUrl('/api/matches/demo', 'https://krikbuzz-api.onrender.com'),
      'https://krikbuzz-api.onrender.com/api/matches/demo'
    );
    assert.equal(
      buildMatchWebSocketUrl({
        configuredUrl: 'wss://krikbuzz-api.onrender.com/ws',
        fallbackOrigin: 'https://krikbuzz.vercel.app',
        matchId: 'demo match',
        since: 12,
        production: true,
      }),
      'wss://krikbuzz-api.onrender.com/ws?matchId=demo+match&since=12'
    );
    assert.throws(
      () =>
        buildMatchWebSocketUrl({
          configuredUrl: 'ws://krikbuzz-api.onrender.com/ws',
          fallbackOrigin: 'https://krikbuzz.vercel.app',
          matchId: 'demo',
          since: 0,
          production: true,
        }),
      /WSS URL/
    );
  });

  it('requires valid public backend endpoints for Vercel builds', () => {
    const scriptPath = path.resolve(process.cwd(), '../client/scripts/validate-deploy-env.mjs');
    const configured = spawnSync(process.execPath, [scriptPath], {
      encoding: 'utf8',
      env: {
        ...process.env,
        VITE_API_BASE_URL: 'https://krikbuzz-api.onrender.com',
        VITE_WS_URL: 'wss://krikbuzz-api.onrender.com/ws',
      },
    });
    assert.equal(configured.status, 0, configured.stderr);

    const invalid = spawnSync(process.execPath, [scriptPath], {
      encoding: 'utf8',
      env: {
        ...process.env,
        VITE_API_BASE_URL: 'http://krikbuzz-api.onrender.com',
        VITE_WS_URL: 'ws://krikbuzz-api.onrender.com/ws',
      },
    });
    assert.equal(invalid.status, 1);
    assert.match(invalid.stderr, /HTTPS origin/);
  });
});
