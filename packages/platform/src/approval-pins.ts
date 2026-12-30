/**
 * Content-pinned operator approvals: something an agent or a clone could have
 * written is honoured only while its digest matches what a person approved.
 *
 * The store is re-read on every check, so an approval recorded by another host
 * applies without a restart. Keep it outside any workspace.
 */
import { type FileSystem, nodeFileSystem } from './fs.ts';
import { readJsonFile, writeJsonAtomic } from './json-file.ts';

export const CODE_TRUST_FILE = 'code-trust.json';

export type PinVerdict = 'approved' | 'unapproved' | 'changed';

export interface ApprovalPins {
  verdict(key: string, digest: string): Promise<PinVerdict>;
  approve(key: string, digest: string): Promise<void>;
}

function decodePins(raw: unknown): Map<string, string> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return new Map();
  return new Map(Object.entries(raw).filter((pin): pin is [string, string] => typeof pin[1] === 'string'));
}

export function createApprovalPins(options: {
  readonly storePath: string;
  readonly fs?: FileSystem;
}): ApprovalPins {
  const fs = options.fs ?? nodeFileSystem;
  // A missing or unreadable store approves nothing.
  const load = (): Promise<Map<string, string>> =>
    readJsonFile(options.storePath, undefined, fs).then(decodePins, () => decodePins(null));
  let writes: Promise<void> = Promise.resolve();

  return {
    async verdict(key, digest) {
      const pinned = (await load()).get(key);
      if (pinned === undefined) return 'unapproved';
      return pinned === digest ? 'approved' : 'changed';
    },
    approve(key, digest) {
      const write = writes.then(async () => {
        const pins = await load();
        pins.set(key, digest);
        await writeJsonAtomic(options.storePath, Object.fromEntries(pins), {}, fs);
      });
      // A failed write must not poison later approvals.
      writes = write.catch(() => undefined);
      return write;
    },
  };
}
