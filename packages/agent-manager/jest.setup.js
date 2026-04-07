/**
 * Jest setup file
 * Mock platform detection to simulate Unix environment for tests
 */

jest.doMock('./src/utils/platform.ts', () => {
  return {
    isWindows: false,
    spawnPSSync: jest.fn(),
    execPS: jest.fn(),
  };
});
