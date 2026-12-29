import { startWorker } from './jobs.js';
import { pool } from './db.js';

console.log(JSON.stringify({ level: 'info', msg: 'Worker started' }));
const stop = startWorker();
for (const signal of ['SIGTERM', 'SIGINT'] as const)
  process.on(signal, async () => { await stop(); await pool.end(); process.exit(0); });
