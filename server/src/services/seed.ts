import bcrypt from 'bcrypt';
import { env } from '../config/env.js';
import { User } from '../models/User.js';
import { ensureDemoMatch } from './matchService.js';

const BCRYPT_ROUNDS = 10;

export async function ensureAdminUser(): Promise<{ email: string; created: boolean }> {
  const email = env.ADMIN_EMAIL.trim().toLowerCase();
  const existing = await User.findOne({ email });
  if (existing) {
    if (existing.role !== 'admin') {
      existing.role = 'admin';
      await existing.save();
    }
    return { email, created: false };
  }

  const passwordHash = await bcrypt.hash(env.ADMIN_PASSWORD, BCRYPT_ROUNDS);
  await User.create({
    name: env.ADMIN_NAME,
    email,
    passwordHash,
    role: 'admin',
  });
  return { email, created: true };
}

export async function seedDatabase(): Promise<{ adminEmail: string; adminCreated: boolean; matchId: string }> {
  const admin = await ensureAdminUser();
  const match = await ensureDemoMatch(env.DEMO_MATCH_ID);
  return {
    adminEmail: admin.email,
    adminCreated: admin.created,
    matchId: match.matchId,
  };
}
