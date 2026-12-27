import { Pool } from 'pg';
import { getEnv } from '../../src/config/env.js';

const PROBE_TIMEOUT_MS = 3_000;

let cachedReachabilityPromise: Promise<boolean> | null = null;

function buildProbeSslConfig(connectionString: string): { rejectUnauthorized: boolean } | undefined {
  const allowInsecureSsl = process.env.DATABASE_SSL_REJECT_UNAUTHORIZED === 'false';
  try {
    const parsed = new URL(connectionString);
    const sslMode = parsed.searchParams.get('sslmode')?.toLowerCase();
    const isNeonHost = parsed.hostname.endsWith('.neon.tech') || parsed.hostname.includes('neon.tech');
    if (sslMode === 'disable') {
      return undefined;
    }
    if (sslMode === 'verify-full' || sslMode === 'verify-ca' || sslMode === 'require' || isNeonHost) {
      return { rejectUnauthorized: !allowInsecureSsl };
    }
  } catch {
    if (connectionString.includes('sslmode=require') || connectionString.includes('neon.tech')) {
      return { rejectUnauthorized: !allowInsecureSsl };
    }
  }
  return undefined;
}

async function probeDatabase(): Promise<boolean> {
  let connectionString: string;
  try {
    connectionString = getEnv().databaseUrl;
  } catch {
    return false;
  }

  if (!connectionString || connectionString.trim().length === 0) {
    return false;
  }

  const ssl = buildProbeSslConfig(connectionString);
  const pool = new Pool({
    connectionString,
    max: 1,
    connectionTimeoutMillis: PROBE_TIMEOUT_MS,
    idleTimeoutMillis: 1_000,
    ...(ssl ? { ssl } : {}),
  });

  pool.on('error', () => {
    // Ignore idle connection errors during reachability probing.
  });

  let timer: NodeJS.Timeout | undefined;
  try {
    const queryPromise = pool.query('SELECT 1');
    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('DB probe timeout')), PROBE_TIMEOUT_MS);
      timer.unref?.();
    });
    await Promise.race([queryPromise, timeoutPromise]);
    return true;
  } catch {
    return false;
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
    await pool.end().catch(() => undefined);
  }
}

export function isDatabaseReachable(): Promise<boolean> {
  if (cachedReachabilityPromise === null) {
    cachedReachabilityPromise = probeDatabase();
  }
  return cachedReachabilityPromise;
}
