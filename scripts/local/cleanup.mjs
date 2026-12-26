/** Validate the complete stop list before any Docker mutation. */
export function cleanupTargets(state, directory, containers) {
  if (state.directory !== directory || !Number.isSafeInteger(state.pid) || state.pid <= 0 ||
      typeof state.instance !== 'string' || !state.instance ||
      (state.container !== null && !/^circleup-local-gateway-[0-9a-f-]+$/.test(state.container)) ||
      typeof state.projectName !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,62}$/.test(state.projectName) ||
      !Number.isInteger(state.ports?.dashboard) || state.ports.dashboard < 1 || state.ports.dashboard > 65535) {
    throw new Error('Invalid local runtime record; refusing cleanup');
  }

  const targets = containers.filter(container =>
    container.Name === '/' + state.container ||
    container.Config.Labels?.['com.docker.compose.project'] === state.projectName);

  for (const container of targets) {
    if (container.Config.Labels?.['circleup.local.directory'] !== directory) {
      throw new Error('Runtime resource ownership mismatch; refusing cleanup');
    }
  }

  return targets.map(container => container.Id);
}
