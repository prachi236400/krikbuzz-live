import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { isValidProductionClientOrigin, parseClientOrigins } from './origin.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootEnvPath = path.resolve(__dirname, '../../../.env');
dotenv.config({ path: rootEnvPath });
dotenv.config();

const booleanString = z
  .enum(['true', 'false'])
  .default('true')
  .transform((value) => value === 'true');

function isRedisUrl(value: string): boolean {
  if (!value) return true;
  try {
    const parsedUrl = new URL(value);
    return (
      (parsedUrl.protocol === 'redis:' || parsedUrl.protocol === 'rediss:') &&
      Boolean(parsedUrl.hostname)
    );
  } catch {
    return false;
  }
}

function hasExpectedBase64UrlLength(value: string, expectedBytes: number): boolean {
  return /^[A-Za-z0-9_-]+$/.test(value) && Buffer.from(value, 'base64url').byteLength === expectedBytes;
}

function isValidVapidSubject(value: string): boolean {
  try {
    const protocol = new URL(value).protocol;
    return protocol === 'mailto:' || protocol === 'https:';
  } catch {
    return false;
  }
}

function isValidProductionMongoUri(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      (url.protocol === 'mongodb:' || url.protocol === 'mongodb+srv:') &&
      Boolean(url.hostname) &&
      !['localhost', '127.0.0.1', '::1'].includes(url.hostname)
    );
  } catch {
    return false;
  }
}

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  CLIENT_ORIGIN: z.string().default('http://localhost:5173'),
  MONGODB_URI: z.string().min(1).default('mongodb://127.0.0.1:27017/krikbuzz'),
  MONGODB_TEST_URI: z.string().min(1).default('mongodb://127.0.0.1:27017/krikbuzz_test'),
  REDIS_URL: z
    .string()
    .trim()
    .default('')
    .refine(isRedisUrl, {
      message: 'REDIS_URL must use the redis:// or rediss:// protocol',
    }),
  JWT_SECRET: z
    .string()
    .min(16, 'JWT_SECRET must be at least 16 characters'),
  JWT_EXPIRES_IN: z.string().default('7d'),
  DEMO_MATCH_ID: z.string().min(1).default('demo'),
  SIMULATOR_ENABLED: booleanString,
  SIMULATOR_INTERVAL_MS: z.coerce.number().int().min(1000).default(3000),
  ADMIN_NAME: z.string().min(1).default('Match Admin'),
  ADMIN_EMAIL: z.string().email(),
  ADMIN_PASSWORD: z.string().min(8),
  GEMINI_API_KEY: z.string().trim().max(256).optional().default(''),
  GEMINI_MODEL: z.string().min(1).default('gemini-2.5-flash'),
  COMMENTARY_QUEUE_MAX_SIZE: z.coerce.number().int().positive().default(100),
  COMMENTARY_REQUEST_INTERVAL_MS: z
    .coerce.number()
    .int()
    .min(0)
    .default((process.env.NODE_TEST_CONTEXT || process.env.NODE_ENV === 'test') ? 0 : 1000),
  COMMENTARY_CIRCUIT_FAILURE_THRESHOLD: z.coerce.number().int().positive().default(3),
  COMMENTARY_CIRCUIT_COOLDOWN_MS: z.coerce.number().int().positive().default(60000),
  VAPID_PUBLIC_KEY: z
    .string()
    .trim()
    .default('')
    .refine((value) => !value || hasExpectedBase64UrlLength(value, 65), {
      message: 'VAPID_PUBLIC_KEY must be a valid base64url-encoded P-256 public key',
    }),
  VAPID_PRIVATE_KEY: z
    .string()
    .trim()
    .default('')
    .refine((value) => !value || hasExpectedBase64UrlLength(value, 32), {
      message: 'VAPID_PRIVATE_KEY must be a valid base64url-encoded P-256 private key',
    }),
  VAPID_SUBJECT: z.string().trim().default(''),
  CHAT_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(5),
  CHAT_RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(10000),
}).superRefine((config, context) => {
  const vapidValues = [
    config.VAPID_PUBLIC_KEY,
    config.VAPID_PRIVATE_KEY,
    config.VAPID_SUBJECT,
  ];
  if (vapidValues.some(Boolean) && !vapidValues.every(Boolean)) {
    context.addIssue({
      code: 'custom',
      path: ['VAPID_PUBLIC_KEY'],
      message: 'VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, and VAPID_SUBJECT must be configured together',
    });
  }
  if (config.VAPID_SUBJECT && !isValidVapidSubject(config.VAPID_SUBJECT)) {
    context.addIssue({
      code: 'custom',
      path: ['VAPID_SUBJECT'],
      message: 'VAPID_SUBJECT must be a mailto: or https: URL',
    });
  }
  if (config.NODE_ENV === 'production') {
    if (!process.env.MONGODB_URI || !isValidProductionMongoUri(config.MONGODB_URI)) {
      context.addIssue({
        code: 'custom',
        path: ['MONGODB_URI'],
        message: 'MONGODB_URI must be explicitly set to a non-local MongoDB/Atlas connection.',
      });
    }
    const origins = parseClientOrigins(config.CLIENT_ORIGIN);
    if (
      !process.env.CLIENT_ORIGIN ||
      origins.length === 0 ||
      !origins.every(isValidProductionClientOrigin)
    ) {
      context.addIssue({
        code: 'custom',
        path: ['CLIENT_ORIGIN'],
        message: 'CLIENT_ORIGIN must explicitly list one or more HTTPS frontend origins.',
      });
    }
    if (!process.env.ADMIN_EMAIL) {
      context.addIssue({
        code: 'custom',
        path: ['ADMIN_EMAIL'],
        message: 'ADMIN_EMAIL must be explicitly set in production.',
      });
    }
  }
});

const parsed = envSchema.safeParse(process.env);
if (!parsed.success) {
  console.error('Invalid environment configuration:', parsed.error.flatten().fieldErrors);
  process.exit(1);
}

export const env = parsed.data;

if (
  env.NODE_ENV === 'production' &&
  (!process.env.JWT_SECRET || env.JWT_SECRET.length < 32)
) {
  console.error(
    'Insecure configuration: JWT_SECRET must be explicitly set to at least 32 random characters in production.'
  );
  process.exit(1);
}

if (env.NODE_ENV === 'production' && !process.env.ADMIN_PASSWORD) {
  console.error(
    'Insecure configuration: ADMIN_PASSWORD must be explicitly set in production.'
  );
  process.exit(1);
}
