import type { Config } from 'jest';

const config: Config = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  rootDir: '.',
  testMatch: ['**/src/tests/**/*.test.ts'],
  setupFiles: ['<rootDir>/test/environment.cjs'],
  setupFilesAfterEnv: ['<rootDir>/test/cleanup.ts'],
  moduleNameMapper: {
    '^@/(.*)$': '<rootDir>/src/$1',
    '^@aws-sdk/(.*)$': '<rootDir>/src/tests/mocks/aws-sdk.ts',
  },
  testTimeout: 30000,
  maxWorkers: 1,
  clearMocks: true,
};

export default config;
