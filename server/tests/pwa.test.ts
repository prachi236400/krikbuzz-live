import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, it } from 'node:test';

const clientRoot = path.resolve(process.cwd(), '../client');

describe('PWA installability and cache boundaries', () => {
  it('serves a standalone manifest with valid 192px and 512px PNG icons', async () => {
    const manifest = JSON.parse(
      await readFile(path.join(clientRoot, 'public', 'manifest.webmanifest'), 'utf8')
    ) as {
      name: string;
      short_name: string;
      start_url: string;
      display: string;
      theme_color: string;
      icons: Array<{ src: string; sizes: string; type: string }>;
    };
    assert.equal(manifest.name, 'Krikbuzz Live');
    assert.equal(manifest.start_url, '/');
    assert.equal(manifest.display, 'standalone');
    assert.match(manifest.theme_color, /^#[0-9a-f]{6}$/i);
    for (const [size, filename] of [
      [192, 'icon-192.png'],
      [512, 'icon-512.png'],
    ] as const) {
      const icon = await readFile(path.join(clientRoot, 'public', 'icons', filename));
      assert.equal(icon.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
      assert.equal(icon.readUInt32BE(16), size);
      assert.equal(icon.readUInt32BE(20), size);
      assert.ok(
        manifest.icons.some(
          (entry) =>
            entry.src === `/icons/${filename}` &&
            entry.sizes === `${size}x${size}` &&
            entry.type === 'image/png'
        )
      );
    }
  });

  it('links the manifest, registers a service worker, and leaves API responses network-only', async () => {
    const [html, main, worker] = await Promise.all([
      readFile(path.join(clientRoot, 'index.html'), 'utf8'),
      readFile(path.join(clientRoot, 'src', 'main.tsx'), 'utf8'),
      readFile(path.join(clientRoot, 'public', 'service-worker.js'), 'utf8'),
    ]);
    assert.match(html, /rel="manifest" href="\/manifest\.webmanifest"/);
    assert.match(html, /name="theme-color"/);
    assert.match(main, /serviceWorker\.register\('\/service-worker\.js'\)/);
    assert.match(worker, /url\.pathname\.startsWith\('\/api\/'\)/);
    assert.match(worker, /request\.headers\.has\('authorization'\)/);
    assert.match(worker, /request\.headers\.has\('cookie'\)/);
    assert.match(worker, /addEventListener\('push'/);
    assert.match(worker, /showNotification\(/);
    assert.match(worker, /addEventListener\('notificationclick'/);
  });
});
