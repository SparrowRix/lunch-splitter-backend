/** Integration tests: need a running PostgreSQL (docker compose up -d); the test database is prepared by test/prepare-test-db.cjs. */
module.exports = {
  testEnvironment: 'node',
  transform: { '^.+\\.ts$': ['ts-jest', { tsconfig: 'tsconfig.json' }] },
  testMatch: ['<rootDir>/test/**/*.int-spec.ts'],
  // Отдельная база: тесты делают TRUNCATE (см. test/test-database.cjs).
  setupFiles: ['<rootDir>/test/int-env.cjs'],
  testTimeout: 30000,
  // Нативный @napi-rs/canvas держит собственный хендл сборщика мусора (CustomGC),
  // и без этого Jest не завершается после тестов.
  forceExit: true,
};
