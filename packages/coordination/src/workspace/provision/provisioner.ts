/**
 * Environment provisioning of a new worktree. `plan` runs before anything is
 * created, `populate` while the repository is locked, `setup` after it is free.
 */
import type { ApprovalPins } from '@dirijen/platform';
import { nodeFileSystem } from '@dirijen/platform/fs';
import { sanitizeChildEnv } from '../../config/env-contract.ts';
import type { CoordStore } from '../../store.ts';
import type { ProvisionedPath, WorkspaceLease } from '../../types.ts';
import type { WorkspaceConfig } from '../config.ts';
import type { WorkspaceGit } from '../git.ts';
import { isUnchanged } from '../snapshot.ts';
import { loadWorktreeConfig, mainCheckout } from './approval.ts';
import { copyBatch, listAllowlisted, listCarried, type ProvisionResult } from './files.ts';
import { allocatePort } from './port.ts';
import { runSetup, type SetupRunner } from './setup.ts';
import type { WorktreeConfig } from './worktree-config.ts';

interface ProvisionPlan {
  readonly checkout: string;
  readonly config: WorktreeConfig;
}

export type SetupOutcome = 'none' | 'ran' | 'skipped_unreviewed_content';

interface PopulateRequest {
  readonly repoRoot: string;
  readonly worktreePath: string;
  readonly includeDirty: boolean;
  /** The lease this one stacks on; its carried work follows. */
  readonly source?: WorkspaceLease;
}

interface SetupRequest {
  readonly plan: ProvisionPlan | null;
  readonly lease: WorkspaceLease;
  readonly includeDirty: boolean;
}

export interface Provisioner {
  plan(repoRoot: string): Promise<ProvisionPlan | null>;
  populate(
    plan: ProvisionPlan | null,
    request: PopulateRequest,
  ): Promise<ProvisionResult & { readonly port?: number }>;
  setup(request: SetupRequest): Promise<SetupOutcome>;
}

export interface ProvisionerDeps {
  readonly git: WorkspaceGit;
  readonly store: CoordStore;
  readonly config: WorkspaceConfig;
  readonly approvals?: ApprovalPins | undefined;
  /** Host environment the setup commands inherit, minus Dirijen secrets. */
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly runSetupCommand?: SetupRunner | undefined;
}

async function samePath(left: string, right: string): Promise<boolean> {
  const real = (path: string) => nodeFileSystem.realpath(path).catch(() => path);
  return (await real(left)) === (await real(right));
}

/**
 * Setup commands execute files of the worktree. Skip them when it holds content
 * that never passed through the main checkout, such as another participant's
 * commits: that content has not been reviewed.
 */
async function reviewedContent(
  git: WorkspaceGit,
  checkout: string,
  lease: WorkspaceLease,
  includeDirty: boolean,
): Promise<boolean> {
  const merged = await git(checkout, ['merge-base', '--is-ancestor', lease.baseCommit, 'HEAD']);
  return merged.exitCode === 0 && (!includeDirty || (await samePath(checkout, lease.rootCwd)));
}

export function createProvisioner(deps: ProvisionerDeps): Provisioner {
  const { git, config, store } = deps;

  /**
   * A removed worktree frees its port. A reused path belongs to its newest lease,
   * and the path being provisioned has none yet.
   */
  const takenPorts = (provisioning: string): Set<number> => {
    const byPath = new Map(
      store
        .listOpenWorkspaces()
        .sort((a, b) => a.createdAt - b.createdAt)
        .map((lease) => [lease.worktreePath, lease]),
    );
    byPath.delete(provisioning);
    return new Set(
      [...byPath.values()].flatMap((lease) =>
        lease.port !== undefined && nodeFileSystem.existsSync(lease.worktreePath) ? [lease.port] : [],
      ),
    );
  };

  async function carryFrom(source: WorkspaceLease): Promise<ProvisionedPath[]> {
    const unchanged: ProvisionedPath[] = [];
    for (const entry of source.provisioned ?? []) {
      if (entry.digest === undefined) continue;
      if (await isUnchanged(source.worktreePath, entry.path, entry.digest)) unchanged.push(entry);
    }
    return unchanged;
  }

  return {
    async plan(repoRoot) {
      const checkout = await mainCheckout(git, repoRoot);
      if (checkout === null) return null;
      const loaded = await loadWorktreeConfig(checkout, deps.approvals);
      return loaded === null ? null : { checkout, config: loaded };
    },

    async populate(plan, request) {
      const result: ProvisionResult = { provisioned: [], rejected: [] };
      const targetRoot = request.worktreePath;
      if (plan !== null) {
        await copyBatch(
          {
            sourceRoot: plan.checkout,
            targetRoot,
            paths: await listAllowlisted(git, plan.checkout, plan.config.copy, config.metadataDir),
            carried: false,
          },
          result,
        );
      }
      if (request.source !== undefined) {
        const paths = (await carryFrom(request.source)).map((entry) => entry.path);
        await copyBatch(
          { sourceRoot: request.source.worktreePath, targetRoot, paths, carried: true },
          result,
        );
      }
      if (request.includeDirty) {
        const paths = await listCarried(git, request.repoRoot, config.metadataDir);
        await copyBatch({ sourceRoot: request.repoRoot, targetRoot, paths, carried: true }, result);
      }
      const port = plan?.config.port;
      return {
        ...result,
        ...(port !== undefined ? { port: allocatePort(port.base, port.step, takenPorts(targetRoot)) } : {}),
      };
    },

    async setup({ plan, lease, includeDirty }) {
      if (plan === null || plan.config.setup.length === 0) return 'none';
      if (!(await reviewedContent(git, plan.checkout, lease, includeDirty))) {
        return 'skipped_unreviewed_content';
      }
      await runSetup(
        plan.config.setup,
        {
          cwd: lease.worktreePath,
          env: sanitizeChildEnv(deps.env, lease.port === undefined ? {} : { PORT: String(lease.port) }),
          timeoutMs: config.setupTimeoutMs,
        },
        deps.runSetupCommand,
      );
      return 'ran';
    },
  };
}
