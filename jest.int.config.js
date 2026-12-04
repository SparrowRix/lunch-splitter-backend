/** Integration tests: need a running PostgreSQL (docker compose up -d) with migrations applied. */
module.exports = {
  testEnvironment: 'node',
  transform: { '^.+\.ts$': ['ts-jest', { tsconfig: 'tsconfig.json' }] },
  testMatch: ['<rootDir>/test/**/*.int-spec.ts'],
  testTimeout: 30000,
};
