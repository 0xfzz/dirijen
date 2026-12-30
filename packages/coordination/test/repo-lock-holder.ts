/**
 * Test fixture: take the repository lock named on the command line, report, and
 * hold it until killed.
 */
import { createRepositoryLock } from '../src/lock/repository-lock.ts';

await createRepositoryLock()(process.argv[2] as string, async () => {
  process.stdout.write('held\n');
  await new Promise((resolve) => setTimeout(resolve, 60_000));
});
