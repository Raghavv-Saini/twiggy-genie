import { loadEnv } from '../src/config/env.js';
import { closePool, getPool } from '../src/db/pool.js';

async function main(): Promise<void> {
  loadEnv();
  const pool = getPool();
  try {
    await pool.query('SELECT 1');
    console.log('env=ok db=connected');
  } finally {
    await closePool();
  }
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : 'Unknown error';
  console.error(`env_check_failed: ${message}`);
  process.exit(1);
});
