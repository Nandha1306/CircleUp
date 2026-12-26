/**
 * May this checkout use a resource? One made before ownership labels existed has none and is accepted,
 * so an older local database keeps working. Another checkout's label is always refused.
 */
export function owns(labels, directory) {
  const owner = labels?.['circleup.local.directory'];

  // Windows terminals open the same folder as d:\ or D:\.
  return owner === undefined || owner.toLowerCase() === directory.toLowerCase();
}

/** Validate the complete stop list before any Docker mutation. */
export function cleanupTargets(state, directory, containers) {
  if (state.directory?.toLowerCase() !== directory.toLowerCase() || !Number.isSafeInteger(state.pid) || state.pid <= 0 ||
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
    if (!owns(container.Config.Labels, directory)) {
      throw new Error('Runtime resource ownership mismatch; refusing cleanup');
    }
  }

  return targets.map(container => container.Id);
}
