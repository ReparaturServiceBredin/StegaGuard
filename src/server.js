'use strict';
const config = require('./config');
const db = require('./db');
const { migrate } = require('./db/migrate');
const { bootstrap } = require('./db/bootstrap');
const { createApp } = require('./app');
const jobs = require('./services/jobs');

async function main() {
  // Auf die Datenbank warten (Docker-Start)
  for (let i = 1; ; i++) {
    try {
      await db.query('SELECT 1');
      break;
    } catch (e) {
      if (i >= 30) throw e;
      console.log(`Warte auf Datenbank … (${i})`);
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
  await migrate();
  const hasCompany = await db.one('SELECT 1 AS x FROM company WHERE id = 1');
  if (!hasCompany && config.demoMode) {
    console.log('Leere Datenbank im Demo-Modus – lege Demo-Daten an …');
    await require('./db/seed').seed();
  } else {
    await bootstrap();
  }
  const app = createApp();
  const server = app.listen(config.port, () => {
    console.log(`StegaGuard läuft auf Port ${config.port} – ${config.publicUrl}${config.demoMode ? ' (DEMO-MODUS)' : ''}`);
  });
  if (config.jobsEnabled) jobs.start();

  const shutdown = () => {
    console.log('Fahre herunter …');
    jobs.stop();
    server.close(() => db.pool.end().then(() => process.exit(0)));
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

main().catch((e) => {
  console.error('Start fehlgeschlagen:', e);
  process.exit(1);
});
