import { lstatSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

// Resolve once per server process. Never traverse an unsupported inner repository
// to connect to a broader parent, or use a previous session's root.
export function workspaceRoot(start = process.cwd()) {
  const home = homedir();
  for (let dir = realpathSync(start); dir !== home && dirname(dir) !== dir; dir = dirname(dir)) {
    const marker = join(dir, '.git');
    const metadata = lstatSync(marker, { throwIfNoEntry: false });
    if (!metadata) continue;
    if (!metadata.isDirectory() || !lstatSync(join(marker, 'index'), { throwIfNoEntry: false })?.isFile()) return null;
    return dir;
  }
  return null;
}
