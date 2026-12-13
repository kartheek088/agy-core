import { workspaceRoot } from './workspace.mjs';
import { statSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute } from 'node:path';
import { parseArgs } from 'node:util';
import { serveStdio, StdioServerTransport } from '@modelcontextprotocol/server/stdio';

try {
  if (process.platform !== 'linux' || !process.getuid() || Number(process.versions.node.split('.')[0]) < 22) {
    throw new Error('Use non-root Linux with procfs and Node.js 22 or newer.');
  }

  const { values } = parseArgs({ options: {
    auto: { type: 'boolean' }, root: { type: 'string' }, 'state-dir': { type: 'string' }, 'allow-state-writes': { type: 'boolean' },
  } });
  if (values.auto && Object.keys(values).length !== 1) throw new Error('Automatic mode is read-only and takes no other flags.');
  const approvedRoot = values.auto ? workspaceRoot() : values.root;
  const stateDir = values['state-dir'];
  const allowWrites = values['allow-state-writes'] === true;
  if (!values.auto && (!approvedRoot || !isAbsolute(approvedRoot) || allowWrites && !stateDir)) {
    throw new Error('Usage: node mcp/server.mjs --root /absolute/project [--state-dir /private/state [--allow-state-writes]]');
  }

  // Only the MCP process uses this executable search path. The shared engine
  // snapshots it on import and gives its child processes a minimal environment.
  process.env.PATH = '/usr/bin:/bin';
  const { canonicalRoot, hasSensitiveContent, safePath, withApprovedDirectory } = await import('../scripts/repository.mjs');
  const root = approvedRoot ? canonicalRoot(approvedRoot) : null;
  if (root && (root !== approvedRoot || root === homedir() || root.split('/').length < 3 ||
      /^(?:\/proc|\/sys|\/dev|\/etc)(?:\/|$)/.test(root) || !safePath(root.slice(1)) || hasSensitiveContent(root))) {
    throw new Error('Supply the exact canonical path of an approved project, outside personal and system directories.');
  }
  const identity = root && withApprovedDirectory(root, workspace => workspace.identity);
  if (stateDir !== undefined) {
    if (!isAbsolute(stateDir) || canonicalRoot(stateDir) !== stateDir ||
        stateDir === root || stateDir.startsWith(root + '/')) {
      throw new Error('Use an existing canonical state directory outside the project.');
    }
    const stat = statSync(stateDir);
    if (!stat.isDirectory() || stat.uid !== process.getuid() || stat.mode & 0o077) {
      throw new Error('The state directory must be private (mode 0700) and owned by the current user.');
    }
    process.env.XDG_STATE_HOME = stateDir;
  }

  const { createServer } = await import('./tools.mjs');
  const transport = new StdioServerTransport(process.stdin, process.stdout, { maxBufferSize: 65536 });
  let logged = false;
  const handle = serveStdio(() => createServer({ root, identity, allowWrites }), {
    transport, maxSubscriptions: 0,
    onerror: () => {
      if (logged) return;
      logged = true;
      process.stderr.write('AGY-Core MCP rejected invalid or oversized stdio traffic. Check client framing and limits.\n');
    },
  });
  const stop = () => {
    process.stdin.destroy();
    void handle.close();
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
} catch (error) {
  const message = error.code ? 'Check canonical paths, runtime prerequisites and launch arguments.' : error.message;
  process.stderr.write('AGY-Core MCP startup failed. ' + message + '\n');
  process.exitCode = 1;
}
