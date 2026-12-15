// Jest's CommonJS runtime cannot load openid-client's ESM bundle. Unit tests
// mock protocol responses; production uses the real maintained library.
module.exports = {
  discovery: jest.fn(),
  randomState: jest.fn(() => 'a'.repeat(43)),
  randomNonce: jest.fn(() => 'test-nonce'),
  randomPKCECodeVerifier: jest.fn(() => 'test-verifier'),
  calculatePKCECodeChallenge: jest.fn(async () => 'test-challenge'),
  buildAuthorizationUrl: jest.fn(() => new URL('https://identity.example/authorize')),
  authorizationCodeGrant: jest.fn(),
};
