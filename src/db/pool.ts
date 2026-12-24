import { Pool, type PoolConfig } from 'pg';
import { getEnv } from '../config/env.js';

function buildPoolConfig(connectionString: string): PoolConfig {
  let useSsl = false;
  let rejectUnauthorized = false;

  try {
    const parsed = new URL(connectionString);
    const sslMode = parsed.searchParams.get('sslmode')?.toLowerCase();
    const isNeonHost = parsed.hostname.endsWith('.neon.tech') || parsed.hostname.includes('neon.tech');

    if (sslMode === 'disable') {
      useSsl = false;
    } else if (sslMode === 'verify-full' || sslMode === 'verify-ca') {
      useSsl = true;
      rejectUnauthorized = true;
    } else if (sslMode === 'require' || isNeonHost) {
      useSsl = true;
      rejectUnauthorized = false;
    }
  } catch {
    if (connectionString.includes('sslmode=require') || connectionString.includes('neon.tech')) {
      useSsl = true;
      rejectUnauthorized = false;
    }
  }

  return {
    connectionString,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 15_000,
    ...(useSsl ? { ssl: { rejectUnauthorized } } : {}),
  };
}

export function createPool(connectionString: string): Pool {
  return new Pool(buildPoolConfig(connectionString));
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
