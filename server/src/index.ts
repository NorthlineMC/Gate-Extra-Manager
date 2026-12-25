import { DEFAULT_MANAGER_PORT } from '@gate-manager/shared';
import { createApp } from './app.js';

async function main(): Promise<void> {
  const port = Number(process.env.PORT || DEFAULT_MANAGER_PORT);
  const host = process.env.HOST || '0.0.0.0';
  const dataDir = process.env.GATE_MANAGER_DATA_DIR || process.env.DATA_DIR || undefined;

  const { app, runtimeManager, logBuffer } = await createApp({
    dataDir,
    enableBackgroundTimers: true,
    logger: process.env.LOG_HTTP === 'true',
    webPanelPort: port,
    webPanelHost: host,
  });

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[gate-manager] Received ${signal}, shutting down gracefully...`);
    logBuffer.emit('INFO', 'manager', `Received ${signal}, shutting down gracefully...`);

    const forceExitTimer = setTimeout(() => {
      console.error('[gate-manager] Graceful shutdown timed out, forcing exit.');
      process.exit(1);
    }, 15000);
    forceExitTimer.unref();

    try {
      await runtimeManager.shutdown();
      await app.close();
      await logBuffer.flush();
      clearTimeout(forceExitTimer);
      process.exit(0);
    } catch (err) {
      console.error('[gate-manager] Error during shutdown:', err);
      await logBuffer.flush().catch(() => undefined);
      clearTimeout(forceExitTimer);
      process.exit(1);
    }
  };

  process.once('SIGINT', () => void shutdown('SIGINT'));
  process.once('SIGTERM', () => void shutdown('SIGTERM'));

  await app.listen({ port, host });
  console.log(
    `[gate-manager] Server listening on http://${host}:${port} (runtimeMode=${runtimeManager.getRuntimeMode()})`,
  );
}

main().catch((err) => {
  console.error('[gate-manager] Fatal startup error:', err);
  process.exit(1);
});
