/**
 * Fake `CliPorts` for command tests: no real processes, timers, env, or cwd.
 */
import type { CliPorts } from '../src/cli/ports.ts';

export function fakeCliPorts(overrides: Partial<CliPorts> = {}): CliPorts {
  return {
    cwd: '/workspace',
    env: {},
    homeDir: '/home/user',
    execPath: '/usr/local/bin/dirijen',
    out: () => {},
    stderr: () => {},
    setExitCode: () => {},
    readStdin: () => '',
    now: () => 1_700_000_000_000,
    sleep: async () => {},
    coordClientFactory: () => {
      throw new Error('coordClientFactory not configured in fake context');
    },
    spawnDaemon: () => {},
    killProcess: () => {},
    waitForShutdownSignal: async () => {},
    coordHost: {
      readDescriptor: () => null,
      readToken: () => null,
      ping: async () => false,
      isPidAlive: () => false,
    },
    startCoordDaemon: async () => {
      throw new Error('startCoordDaemon not configured in fake context');
    },
    ...overrides,
  };
}
