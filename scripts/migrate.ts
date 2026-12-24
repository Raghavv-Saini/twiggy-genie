import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { closePool, getPool } from '../src/db/pool.js';

async function main(): Promise<void> {
  const schemaPath = resolve(process.cwd(), 'db/schema.sql');
  const sql = await readFile(schemaPath, 'utf8');
  const pool = getPool();

  try {
    await pool.query(sql);
    console.log('Migration complete.');
  } finally {
    await closePool();
  }
}

main().catch((err: unknown) => {
  console.error('Migration failed:', err);
  process.exit(1);
});
