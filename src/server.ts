import { createApp } from './app.js';
import { loadEnv } from './config/env.js';
import { closePool } from './db/pool.js';
import { createGenieRouter } from './routes/genie.routes.js';
import { createMcpRouter } from './routes/mcp.routes.js';

const env = loadEnv();
const app = createApp({
  mcpRouter: createMcpRouter(),
  genieRouter: createGenieRouter({
    mcpBaseUrl: `http://127.0.0.1:${env.port}`,
  }),
});

const server = app.listen(env.port, () => {
  console.log(`Twiggy Genie server listening on port ${env.port}`);
});

let shuttingDown = false;

function shutdown(signal: string): void {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  console.log(`Received ${signal}, shutting down gracefully...`);

  const forceExitTimer = setTimeout(() => {
    console.error('Forced exit after shutdown timeout.');
    process.exit(1);
  }, 10_000);
  forceExitTimer.unref();

  server.close(async () => {
    try {
      await closePool();
    } catch (error) {
      console.error('Error closing database pool:', error);
      process.exit(1);
    }
    clearTimeout(forceExitTimer);
    process.exit(0);
  });
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
