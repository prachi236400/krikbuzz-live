import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootEnvPath = path.resolve(__dirname, '../../../.env');
dotenv.config({ path: rootEnvPath });
dotenv.config();

const booleanString = z
  .enum(['true', 'false'])
  .default('true')
  .transform((value) => value === 'true');

const DEV_JWT_SECRET = 'dev-only-krikbuzz-secret-change-in-prod-12345';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(4000),
  CLIENT_ORIGIN: z.string().default('http://localhost:5173'),
  MONGODB_URI: z.string().min(1).default('mongodb://127.0.0.1:27017/krikbuzz'),
  MONGODB_TEST_URI: z.string().min(1).default('mongodb://127.0.0.1:27017/krikbuzz_test'),
  JWT_SECRET: z
    .string()
    .min(16, 'JWT_SECRET must be at least 16 characters')
    .default(DEV_JWT_SECRET),
  JWT_EXPIRES_IN: z.string().default('7d'),
  DEMO_MATCH_ID: z.string().min(1).default('demo'),
  SIMULATOR_ENABLED: booleanString,
  SIMULATOR_INTERVAL_MS: z.coerce.number().int().min(1000).default(3000),
  ADMIN_NAME: z.string().min(1).default('Match Admin'),
  ADMIN_EMAIL: z.string().email().default('admin@krikbuzz.local'),
  ADMIN_PASSWORD: z.string().min(8).default('ChangeMe123!'),
  GEMINI_API_KEY: z.string().optional().default(''),
  GEMINI_MODEL: z.string().min(1).default('gemini-2.5-flash'),
  CHAT_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(5),
  CHAT_RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(10000),
});

const parsed = envSchema.safeParse(process.env);
if (!parsed.success) {
  console.error('Invalid environment configuration:', parsed.error.flatten().fieldErrors);
  process.exit(1);
}

export const env = parsed.data;

if (
  env.NODE_ENV === 'production' &&
  (env.JWT_SECRET === DEV_JWT_SECRET || env.JWT_SECRET.length < 32)
) {
  console.error(
    'Insecure configuration: JWT_SECRET must be explicitly set to at least 32 random characters in production.'
  );
  process.exit(1);
}
