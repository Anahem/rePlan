import { APP_NAME } from '@replan/shared';
import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { openDb } from './db/index.js';
import { startJobs } from './jobs.js';
import { VERSION } from './version.js';

const config = loadConfig();
const db = openDb(config.DATA_DIR);
const app = await buildApp({ config, db });

const stopJobs = startJobs(db, config, app.log);

const shutdown = async (signal: string) => {
  stopJobs();
  app.log.info({ signal }, 'shutting down');
  await app.close();
  db.$client.close();
  process.exit(0);
};
process.once('SIGTERM', () => void shutdown('SIGTERM'));
process.once('SIGINT', () => void shutdown('SIGINT'));

await app.listen({ host: config.HOST, port: config.PORT });
app.log.info({ version: VERSION, dataDir: config.DATA_DIR }, `${APP_NAME} server started`);
