const defaultPorts = {
  events: 8110,
  member: 5173,
  admin: 5174,
  dashboard: 5175,
  gateway: 18444,
  webhook: 18445,
  postgres: 35434,
  valkey: 36380,
  livekitHttp: 7880,
  livekitTcp: 7881,
  livekitUdp: 7882,
} as const;

export type LocalPorts = {
  [K in keyof typeof defaultPorts]: number;
};

export type LocalRuntimeConfig = {
  projectName: string;
  portOffset: number;
  ports: LocalPorts;
};

export function localRuntimeConfig(
  env: NodeJS.ProcessEnv = process.env,
): LocalRuntimeConfig {
  const projectName = env.CIRCLEUP_LOCAL_PROJECT_NAME ?? 'circleup-local-app';

  if (!/^[a-z0-9][a-z0-9_-]{0,62}$/.test(projectName)) {
    throw Error('CIRCLEUP_LOCAL_PROJECT_NAME must be a lowercase Compose project name of at most 63 characters');
  }

  const offsetText = env.CIRCLEUP_LOCAL_PORT_OFFSET ?? '0';

  if (!/^\d+$/.test(offsetText)) {
    throw Error('CIRCLEUP_LOCAL_PORT_OFFSET must be a non-negative integer');
  }

  const portOffset = Number(offsetText);
  const maximumOffset = 65535 - Math.max(...Object.values(defaultPorts));

  if (!Number.isSafeInteger(portOffset) || portOffset > maximumOffset) {
    throw Error(`CIRCLEUP_LOCAL_PORT_OFFSET must be between 0 and ${maximumOffset}`);
  }

  const ports = Object.fromEntries(
    Object.entries(defaultPorts).map(([name, port]) => [name, port + portOffset]),
  ) as LocalPorts;

  if (new Set(Object.values(ports)).size !== Object.keys(ports).length) {
    throw Error('Local runtime ports must be unique');
  }

  return { projectName, portOffset, ports };
}
