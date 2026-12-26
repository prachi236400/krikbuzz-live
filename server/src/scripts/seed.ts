import { connectDatabase, disconnectDatabase } from '../config/db.js';
import { env } from '../config/env.js';
import { ensureAdminUser } from '../services/seed.js';

async function runSeed(): Promise<void> {
  await connectDatabase(env.MONGODB_URI);
  console.log(`Connected to MongoDB: ${env.MONGODB_URI}`);

  const admin = await ensureAdminUser();
  console.log(
    admin.created
      ? `Created demo admin user: ${admin.email}`
      : `Demo admin user already exists: ${admin.email}`
  );

  await disconnectDatabase();
  console.log('Seed complete.');
}

runSeed().catch((err) => {
  console.error('Seed failed:', err);
  process.exit(1);
});
