import { freshInventoryBudget, withRepository } from '../repository.mjs';
import { capture } from '../visual/report.mjs';
import { obtain, tasks, text } from './records.mjs';
import { snapshot } from './snapshot.mjs';
import { withState } from '../state.mjs';

export const visualCheck = 'visual-browser';

function nativeObservation(input) {
  if (!input || typeof input !== 'object' || Object.keys(input).some(key =>
    !['width', 'height', 'artifact', 'observation'].includes(key)) ||
    ![input.width, input.height].every(size => Number.isSafeInteger(size) && size >= 1 && size <= 8192) ||
    !text(input.artifact, 180) || !text(input.observation, 300)) {
    throw new Error('Native visual observation requires dimensions, an artifact label and a concise observation.');
  }
  const { width, height, artifact, observation } = input;
  return { mode: 'native-attestation', status: 'unverified', viewport: { width, height }, artifact, observation,
    limits: ['Operator attestation. AGY-Core did not open the native artifact or execute the browser tool.'] };
}

export async function recordVisual(repo, options) {
  const { request, taskId, root } = options;
  if (Object.keys(request).length !== 1 || !('capture' in request || 'native' in request)) {
    throw new Error('Provide one visual capture request or one native observation.');
  }
  withState(root, repo.identity, state => obtain(tasks(state), taskId), true);
  const current = snapshot(repo);
  const observed = Object.hasOwn(request, 'native') ? nativeObservation(request.native) :
    await capture(repo, request.capture);
  const after = freshInventoryBudget(() => withRepository(root, snapshot, true, options.identity));
  const expected = new Map(current.files.map(({ path, hash }) => [path, hash]));
  const changed = current.fingerprint !== after.fingerprint ||
    observed.assets?.some(({ path, hash }) => expected.get(path) !== hash);
  const status = changed && observed.status !== 'blocked' ?
    'stale' : !current.complete || !after.complete ?
      (observed.status === 'passed' ? 'unverified' : observed.status) : observed.status;
  return withState(root, repo.identity, state => state.locked('quality', () => {
    const store = tasks(state);
    const task = obtain(store, taskId);
    const row = {
      id: visualCheck, workspace: repo.identity, status, fingerprint: current.fingerprint,
      executable: observed.execution?.executable ?? null, args: observed.execution?.args ?? [],
      exitStatus: null,
      limits: [...new Set([...current.limits, ...after.limits, ...observed.limits])],
      visual: observed.mode ? observed : {
        mode: 'isolated-cdp', entry: observed.entry, assets: observed.assets, browser: observed.browser,
        artifacts: observed.artifacts ? observed.artifacts.split('/').at(-1) : null,
        isolation: observed.isolation, timings: observed.timings, diagnostics: observed.diagnostics,
        views: (observed.views ?? []).map(({ viewport, counts, screenshot, interaction, overflow, brokenImages,
          fontReady, truncated, navigationMs, diagnosticMs, screenshotMs }) =>
          ({ viewport, counts, screenshot, interaction, overflow, brokenImages,
            fontReady, truncated, navigationMs, diagnosticMs, screenshotMs })),
      },
      startedAt: observed.startedAt ?? new Date().toISOString(),
      finishedAt: observed.finishedAt ?? new Date().toISOString(),
    };
    task.evidence = [...task.evidence.filter(record => record.id !== visualCheck), row];
    state.put('quality', store);
    return { ...row, artifactDirectory: observed.artifacts };
  }));
}
