module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  rootDir: '.',
  testMatch: ['**/src/tests/**/*.unit.test.ts'],
  setupFiles: ['<rootDir>/test/environment.cjs'],
  clearMocks: true,
  maxWorkers: 1,
};
