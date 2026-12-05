// Перед `pnpm test:int`: создаёт тестовую базу, если её нет, и применяет миграции.
'use strict';

const { spawnSync } = require('node:child_process');
const { Client } = require('pg');
const { testDatabaseUrl } = require('./test-database.cjs');

async function main() {
  const testUrl = testDatabaseUrl();
  const dbName = decodeURIComponent(new URL(testUrl).pathname.slice(1));

  // Подключаемся к служебной базе postgres того же сервера, чтобы создать тестовую.
  const adminUrl = new URL(testUrl);
  adminUrl.pathname = '/postgres';
  const client = new Client({ connectionString: adminUrl.toString() });
  await client.connect();
  try {
    const { rowCount } = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [dbName]);
    if (rowCount === 0) {
      await client.query(`CREATE DATABASE "${dbName.replace(/"/g, '""')}"`);
      console.log(`Создана тестовая база ${dbName}`);
    }
  } finally {
    await client.end();
  }

  // prisma.config.ts читает DATABASE_URL; dotenv не перезаписывает уже заданную переменную.
  const result = spawnSync(
    process.execPath,
    [require.resolve('prisma/build/index.js'), 'migrate', 'deploy'],
    { env: { ...process.env, DATABASE_URL: testUrl }, stdio: ['ignore', 'ignore', 'inherit'] },
  );
  if (result.status !== 0) {
    throw new Error(`prisma migrate deploy для ${dbName} завершился с кодом ${result.status}`);
  }
}

main().catch((error) => {
  console.error(error.message ?? error);
  process.exit(1);
});
