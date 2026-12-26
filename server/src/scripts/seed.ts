import { connectDatabase, disconnectDatabase } from '../config/db.js';
import { env } from '../config/env.js';
import { seedDatabase } from '../services/seed.js';

async function runSeed(): Promise<void> {
  await connectDatabase(env.MONGODB_URI);
  console.log(`Connected to MongoDB: ${env.MONGODB_URI}`);

  const result = await seedDatabase();
  console.log(
    result.adminCreated
      ? `Created demo admin user: ${result.adminEmail}`
      : `Demo admin user already exists: ${result.adminEmail}`
  );
  console.log(`Demo match ready: ${result.matchId}`);

  await disconnectDatabase();
  console.log('Seed complete.');
}

runSeed().catch((err) => {
  console.error('Seed failed:', err);
  process.exit(1);
});
