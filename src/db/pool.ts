import { Pool, type PoolConfig } from 'pg';
import { getEnv } from '../config/env.js';

function buildPoolConfig(connectionString: string): PoolConfig {
  let useSsl = false;
  const allowInsecureSsl = process.env.DATABASE_SSL_REJECT_UNAUTHORIZED === 'false';
  let rejectUnauthorized = !allowInsecureSsl;

  try {
    const parsed = new URL(connectionString);
    const sslMode = parsed.searchParams.get('sslmode')?.toLowerCase();
    const isNeonHost = parsed.hostname.endsWith('.neon.tech') || parsed.hostname.includes('neon.tech');

    if (sslMode === 'disable') {
      useSsl = false;
    } else if (sslMode === 'verify-full' || sslMode === 'verify-ca' || sslMode === 'require' || isNeonHost) {
      useSsl = true;
      rejectUnauthorized = !allowInsecureSsl;
    }
  } catch {
    if (connectionString.includes('sslmode=require') || connectionString.includes('neon.tech')) {
      useSsl = true;
      rejectUnauthorized = !allowInsecureSsl;
    }
  }

  return {
    connectionString,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 15_000,
    statement_timeout: 15_000,
    ...(useSsl ? { ssl: { rejectUnauthorized } } : {}),
  };
}

export function createPool(connectionString: string): Pool {
  const pool = new Pool(buildPoolConfig(connectionString));
  pool.on('error', (err) => {
    console.error(JSON.stringify({ event: 'pg_pool_error', message: err.message }));
  });
  return pool;
}

let sharedPool: Pool | null = null;

export function getPool(): Pool {
  if (sharedPool === null) {
    sharedPool = createPool(getEnv().databaseUrl);
  }
  return sharedPool;
}

export async function closePool(): Promise<void> {
  if (sharedPool !== null) {
    const pool = sharedPool;
    sharedPool = null;
    await pool.end();
  }
}
