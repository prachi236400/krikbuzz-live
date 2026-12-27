import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { describe, it } from 'node:test';

function loadEnv(overrides: Record<string, string>) {
  return spawnSync(
    process.execPath,
    [
      '--import',
      'tsx',
      '--input-type=module',
      '-e',
      "import('./src/config/env.ts').then(({ env }) => process.stdout.write(JSON.stringify({ key: env.GEMINI_API_KEY, vapidPublic: env.VAPID_PUBLIC_KEY })))",
    ],
    {
      cwd: process.cwd(),
      encoding: 'utf8',
      env: {
        ...process.env,
        NODE_ENV: 'test',
        JWT_SECRET: randomBytes(32).toString('base64url'),
        ADMIN_EMAIL: 'admin@test.invalid',
        ADMIN_PASSWORD: randomBytes(18).toString('base64url'),
        GEMINI_API_KEY: '',
        VAPID_PUBLIC_KEY: '',
        VAPID_PRIVATE_KEY: '',
        VAPID_SUBJECT: '',
        ...overrides,
      },
    }
  );
}

describe('server environment validation', () => {
  it('trims the optional server-side key and rejects values longer than 256 characters', () => {
    const valid = loadEnv({ GEMINI_API_KEY: '  test-gemini-key  ' });
    assert.equal(valid.status, 0, valid.stderr);
    assert.deepEqual(JSON.parse(valid.stdout), {
      key: 'test-gemini-key',
      vapidPublic: '',
    });

    const invalid = loadEnv({ GEMINI_API_KEY: 'k'.repeat(257) });
    assert.equal(invalid.status, 1);
    assert.match(invalid.stderr, /GEMINI_API_KEY/);
  });

  it('accepts Redis URLs with supported schemes and rejects other protocols', () => {
    const valid = loadEnv({
      GEMINI_API_KEY: '',
      REDIS_URL: 'rediss://cache.example.test:6380',
    });
    assert.equal(valid.status, 0, valid.stderr);

    const invalid = loadEnv({ GEMINI_API_KEY: '', REDIS_URL: 'https://cache.example.test' });
    assert.equal(invalid.status, 1);
    assert.match(invalid.stderr, /REDIS_URL/);

    const missingHost = loadEnv({ GEMINI_API_KEY: '', REDIS_URL: 'redis://' });
    assert.equal(missingHost.status, 1);
    assert.match(missingHost.stderr, /REDIS_URL/);
  });

  it('validates commentary queue pacing and circuit breaker settings', () => {
    const invalid = loadEnv({ COMMENTARY_QUEUE_MAX_SIZE: '0' });
    assert.equal(invalid.status, 1);
    assert.match(invalid.stderr, /COMMENTARY_QUEUE_MAX_SIZE/);
  });

  it('requires explicit production JWT and admin secrets', () => {
    const sharedDefaults = {
      NODE_ENV: 'production',
      JWT_SECRET: randomBytes(32).toString('base64url'),
      MONGODB_URI: 'mongodb+srv://cluster.example.mongodb.net/krikbuzz',
      CLIENT_ORIGIN: 'https://krikbuzz.vercel.app',
      ADMIN_EMAIL: 'admin@example.com',
    };
    const configured = {
      ...sharedDefaults,
      ADMIN_PASSWORD: randomBytes(18).toString('base64url'),
    };
    assert.equal(loadEnv(configured).status, 0);

    const missingJwt = loadEnv({ ...configured, JWT_SECRET: '' });
    assert.equal(missingJwt.status, 1);
    assert.match(missingJwt.stderr, /JWT_SECRET/);

    const shortJwt = loadEnv({ ...configured, JWT_SECRET: 'too-short' });
    assert.equal(shortJwt.status, 1);
    assert.match(shortJwt.stderr, /JWT_SECRET/);

    const missingAdminPassword = loadEnv({ ...configured, ADMIN_PASSWORD: '' });
    assert.equal(missingAdminPassword.status, 1);
    assert.match(missingAdminPassword.stderr, /ADMIN_PASSWORD/);
  });

  it('requires explicit non-local MongoDB, HTTPS frontend origin, and admin email in production', () => {
    const sharedDefaults = {
      NODE_ENV: 'production',
      JWT_SECRET: randomBytes(32).toString('base64url'),
      ADMIN_PASSWORD: randomBytes(18).toString('base64url'),
      ADMIN_EMAIL: 'admin@example.com',
      MONGODB_URI: 'mongodb+srv://cluster.example.mongodb.net/krikbuzz',
      CLIENT_ORIGIN: 'https://krikbuzz.vercel.app',
    };
    const configured = loadEnv(sharedDefaults);
    assert.equal(configured.status, 0, configured.stderr);

    const missingAtlasUri = loadEnv({ ...sharedDefaults, MONGODB_URI: '' });
    assert.equal(missingAtlasUri.status, 1);
    assert.match(missingAtlasUri.stderr, /MONGODB_URI/);

    const insecureOrigin = loadEnv({
      ...sharedDefaults,
      CLIENT_ORIGIN: 'http://krikbuzz.vercel.app',
    });
    assert.equal(insecureOrigin.status, 1);
    assert.match(insecureOrigin.stderr, /CLIENT_ORIGIN/);

    const missingAdminEmail = loadEnv({ ...sharedDefaults, ADMIN_EMAIL: '' });
    assert.equal(missingAdminEmail.status, 1);
    assert.match(missingAdminEmail.stderr, /ADMIN_EMAIL/);
  });

  it('requires a complete, correctly shaped VAPID configuration and keeps the private key server-side', () => {
    const publicKey = Buffer.alloc(65, 1).toString('base64url');
    const privateKey = Buffer.alloc(32, 2).toString('base64url');
    const valid = loadEnv({
      VAPID_PUBLIC_KEY: publicKey,
      VAPID_PRIVATE_KEY: privateKey,
      VAPID_SUBJECT: 'mailto:ops@krikbuzz.local',
    });
    assert.equal(valid.status, 0, valid.stderr);
    assert.deepEqual(JSON.parse(valid.stdout), { key: '', vapidPublic: publicKey });
    assert.equal(valid.stdout.includes(privateKey), false);

    const partial = loadEnv({ VAPID_PUBLIC_KEY: publicKey });
    assert.equal(partial.status, 1);
    assert.match(partial.stderr, /VAPID_PUBLIC_KEY/);

    const malformed = loadEnv({
      VAPID_PUBLIC_KEY: 'not-a-public-key',
      VAPID_PRIVATE_KEY: privateKey,
      VAPID_SUBJECT: 'http://insecure.example.test',
    });
    assert.equal(malformed.status, 1);
    assert.match(malformed.stderr, /VAPID_PUBLIC_KEY|VAPID_SUBJECT/);
  });
});
