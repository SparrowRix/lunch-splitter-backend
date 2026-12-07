import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Client } from 'pg';

/**
 * Применяет миграции из prisma/migrations при запуске контейнера — то же, что
 * `prisma migrate deploy`, но без самого Prisma CLI: он тянет в образ ~250 МБ
 * (студию, встроенный Postgres, TypeScript), а нужен только ради этого шага.
 *
 * Совместимо с Prisma: та же таблица `_prisma_migrations` и та же контрольная
 * сумма (sha256 файла migration.sql), поэтому на той же базе можно запускать и
 * `prisma migrate deploy` / `prisma migrate status` — они увидят всё применённым.
 * Новые миграции по-прежнему пишутся и проверяются через Prisma на машине разработчика.
 *
 * Запуск: node dist/prisma/migrate.js  (DATABASE_URL из окружения).
 */

/** Ключ блокировки, как у Prisma: два процесса не применяют миграции одновременно. */
const ADVISORY_LOCK = 72707369;

const CREATE_TABLE = `
CREATE TABLE IF NOT EXISTS "_prisma_migrations" (
  "id"                  VARCHAR(36) PRIMARY KEY NOT NULL,
  "checksum"            VARCHAR(64) NOT NULL,
  "finished_at"         TIMESTAMPTZ,
  "migration_name"      VARCHAR(255) NOT NULL,
  "logs"                TEXT,
  "rolled_back_at"      TIMESTAMPTZ,
  "started_at"          TIMESTAMPTZ NOT NULL DEFAULT now(),
  "applied_steps_count" INTEGER NOT NULL DEFAULT 0
)`;

interface AppliedRow {
  migration_name: string;
  finished_at: Date | null;
  rolled_back_at: Date | null;
}

export interface MigrationFile {
  name: string;
  sql: string;
  checksum: string;
}

/** Папки миграций по порядку имён (они начинаются с даты). */
export function readMigrations(dir: string): MigrationFile[] {
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(dir, entry.name, 'migration.sql')))
    .map((entry) => entry.name)
    .sort()
    .map((name) => {
      const sql = readFileSync(join(dir, name, 'migration.sql'), 'utf8');
      return { name, sql, checksum: createHash('sha256').update(sql).digest('hex') };
    });
}

/** Применяет ещё не применённые миграции; возвращает их имена. */
export async function migrate(databaseUrl: string, dir: string): Promise<string[]> {
  const migrations = readMigrations(dir);
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1)', [ADVISORY_LOCK]);
    await client.query(CREATE_TABLE);
    const { rows } = await client.query<AppliedRow>(
      'SELECT migration_name, finished_at, rolled_back_at FROM "_prisma_migrations"',
    );
    // Миграция, начатая и не законченная (так её оставляет Prisma при ошибке), — чинить руками.
    const failed = rows.find((row) => row.finished_at === null && row.rolled_back_at === null);
    if (failed) {
      throw new Error(`Миграция ${failed.migration_name} в базе помечена незавершённой — разберитесь с ней вручную`);
    }
    const done = new Set(rows.filter((row) => row.finished_at !== null).map((row) => row.migration_name));

    const applied: string[] = [];
    for (const migration of migrations) {
      if (done.has(migration.name)) continue;
      // Миграция и запись о ней — в одной транзакции: либо применилась целиком, либо никак.
      await client.query('BEGIN');
      try {
        await client.query(migration.sql);
        await client.query(
          `INSERT INTO "_prisma_migrations" ("id", "checksum", "migration_name", "started_at", "finished_at", "applied_steps_count")
           VALUES ($1, $2, $3, now(), now(), 1)`,
          [randomUUID(), migration.checksum, migration.name],
        );
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw new Error(`Миграция ${migration.name} не применилась: ${error instanceof Error ? error.message : String(error)}`);
      }
      applied.push(migration.name);
    }
    return applied;
  } finally {
    await client.end();
  }
}

if (require.main === module) {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error('Нужен DATABASE_URL');
    process.exit(1);
  }
  migrate(url, resolve(process.env.MIGRATIONS_DIR ?? 'prisma/migrations')).then(
    (applied) => {
      console.log(applied.length ? `Применены миграции:\n  ${applied.join('\n  ')}` : 'Новых миграций нет.');
    },
    (error: unknown) => {
      console.error(error instanceof Error ? error.message : error);
      process.exit(1);
    },
  );
}
