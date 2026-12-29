import { createApp } from './app.js';
import { config } from './config.js';
import { migrate, pool } from './db.js';
import { startWorker } from './jobs.js';
import { redis } from './reports.js';
import { seed } from './seed.js';

await migrate();
if (config.demoSeed) await seed();
const server = createApp().listen(config.port, () => console.log(JSON.stringify({ level: 'info', msg: `API ready on port ${config.port}` })));
const stopWorker = config.inlineWorker ? startWorker() : null;

let closing = false;
for (const signal of ['SIGTERM', 'SIGINT'] as const)
  process.on(signal, async () => {
    if (closing) return;
    closing = true;
    setTimeout(() => process.exit(1), 10_000).unref();
    await new Promise((r) => server.close(r));
    await stopWorker?.();
    redis?.disconnect();
    await pool.end();
    process.exit(0);
  });
