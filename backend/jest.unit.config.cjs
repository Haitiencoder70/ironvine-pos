module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  rootDir: '.',
  testMatch: ['**/src/tests/**/*.unit.test.ts'],
  setupFiles: ['<rootDir>/test/environment.cjs'],
  moduleNameMapper: { '^openid-client$': '<rootDir>/test/openid-client.cjs' },
  clearMocks: true,
  maxWorkers: 1,
};
