/**
 * Injected host ports for the CLI command layer.
 *
 * Deliberately free of OS imports: `src/cli.ts` wires the real process/env/
 * clock/daemon bindings once at the composition root, while tests and embedded
 * hosts supply fakes. Agent commands depend only on these narrow ports.
 */
import type {
  CoordClient,
  CoordClientOptions,
  CoordHostDescriptor,
  RunBudgetPatch,
} from '@dirijen/coordination';
import type { AgentAdapter } from '@dirijen/protocol';

export type CliEnv = Readonly<Record<string, string | undefined>>;

export interface DaemonSpawnRequest {
  /** Executable that launches the daemon (`process.execPath` in the OS adapter). */
  readonly execPath: string;
  /** Child argv after the executable, starting with the CLI entry path. */
  readonly argv: readonly string[];
  readonly cwd: string;
  readonly env: CliEnv;
}

export interface CoordHostPort {
  readDescriptor(stateDir: string): CoordHostDescriptor | null;
  readToken(stateDir: string): string | null;
  ping(stateDir: string, timeoutMs: number): Promise<boolean>;
  isPidAlive(pid: number, startId?: string): boolean;
}

export interface CoordDaemonStartRequest {
  readonly stateDir: string;
  readonly idleTtlSeconds: number;
  readonly adapters: readonly AgentAdapter[];
  readonly cwd: string;
  /** `--skip-integration-hooks`; hooks run otherwise. */
  readonly skipIntegrationHooks?: boolean;
  /** `--trust-local-code`: approve this repository's worktree config at startup. */
  readonly trustLocalCode?: boolean;
  /** `--run-token-budget` / `--run-cost-budget`: the host default, stored once this host runs. */
  readonly runBudget?: RunBudgetPatch;
  /** Home directory holding the approval store. */
  readonly homeDir: string;
  /** Invoked when the host's idle TTL expires (only wired when TTL > 0). */
  readonly onIdle: () => void;
}

export interface CoordDaemonHandle {
  readonly descriptor: CoordHostDescriptor;
  /** Something the operator should read, such as what startup just approved. */
  readonly notice?: string;
  close(): Promise<void>;
}

export type CoordClientFactory = (options: CoordClientOptions) => CoordClient;

/** Host I/O, process, clock, and coordinator client ports used by commands. */
export interface CliPorts {
  /** Working directory for commands that default to the current directory. */
  readonly cwd: string;
  /** Environment map for state/endpoint/auth/root/role/discovery reads. */
  readonly env: CliEnv;
  /** Home directory for default state dir resolution. */
  readonly homeDir: string;
  /** Executable path used to launch the coordinator daemon. */
  readonly execPath: string;
  /** CLI entry path (`process.argv[1]`) used to launch the daemon. */
  readonly entryPath?: string;
  /** One line of stdout output. */
  out(line: string): void;
  /** Raw stderr write; callers include any trailing newline. */
  stderr(text: string): void;
  /** Record the process exit code without touching `process.exitCode`. */
  setExitCode(code: number): void;
  /** Read stdin as UTF-8 (`--task-stdin`). */
  readStdin(): string;
  /** Current wall-clock time in milliseconds. */
  now(): number;
  /** Wait for the given number of milliseconds. */
  sleep(ms: number): Promise<void>;
  /** Construct a broker client for an endpoint/token. */
  coordClientFactory: CoordClientFactory;
  /** Launch the detached coordinator daemon child. */
  spawnDaemon(request: DaemonSpawnRequest): void | Promise<void>;
  /** Send a signal to a process by pid (`daemon --stop`). */
  killProcess(pid: number, signal?: NodeJS.Signals): void;
  /** Resolve on a shutdown signal (`daemon` lifecycle). */
  waitForShutdownSignal(): Promise<void>;
  /** Read coordinator host descriptor/token files and probe liveness. */
  readonly coordHost: CoordHostPort;
  /** Start the in-process coordinator daemon host (`agent daemon`). */
  startCoordDaemon(request: CoordDaemonStartRequest): Promise<CoordDaemonHandle>;
}
