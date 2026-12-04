/** Integration tests: need a running PostgreSQL (docker compose up -d) with migrations applied. */
module.exports = {
  testEnvironment: 'node',
  transform: { '^.+\\.ts$': ['ts-jest', { tsconfig: 'tsconfig.json' }] },
  testMatch: ['<rootDir>/test/**/*.int-spec.ts'],
  testTimeout: 30000,
  // Нативный @napi-rs/canvas держит собственный хендл сборщика мусора (CustomGC),
  // и без этого Jest не завершается после тестов.
  forceExit: true,
};
