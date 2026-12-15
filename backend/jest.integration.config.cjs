module.exports = {
  preset: 'ts-jest', testEnvironment: 'node', rootDir: '.',
  testMatch: ['**/src/tests/**/*.test.ts'], testPathIgnorePatterns: ['\\.unit\\.test\\.ts$'],
  setupFiles: ['<rootDir>/test/environment.cjs'],
  setupFilesAfterEnv: ['<rootDir>/test/cleanup.ts'],
  moduleNameMapper: { '^@aws-sdk/(.*)$': '<rootDir>/src/tests/mocks/aws-sdk.ts', '^openid-client$': '<rootDir>/test/openid-client.cjs' },
  clearMocks: true, maxWorkers: 1, testTimeout: 30000,
};
