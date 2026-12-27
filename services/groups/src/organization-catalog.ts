import type { FastifyInstance } from 'fastify';
import * as grpc from '@grpc/grpc-js';
import { loadSync } from '@grpc/proto-loader';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface Organization {
  id: string;
  name: string;
  region: string;
}

export interface OrganizationCatalog {
  get(id: string): Promise<Organization | undefined>;
  list(region?: string): Promise<Organization[]>;
}

function validOrganization(value: Organization): boolean {
  return /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value.id) &&
    /^[A-Z]{2}$/.test(value.region) && typeof value.name === 'string' && value.name.trim().length > 0;
}

function unavailable(): Error & { statusCode: number } {
  return Object.assign(new Error('Organization metadata unavailable'), { statusCode: 503 });
}

function unavailableCatalog(): OrganizationCatalog {
  return {
    get: async () => { throw unavailable(); },
    list: async () => { throw unavailable(); },
  };
}

/** Read Admin organization metadata only through its private mTLS service. */
class OrganizationCatalogClient implements OrganizationCatalog {
  private readonly client: grpc.Client;
  private readonly getMethod: grpc.MethodDefinition<{ organizationId: string }, Organization>;
  private readonly listMethod: grpc.MethodDefinition<
    { region: string; pageSize: number; pageToken: string },
    { organizations: Organization[]; nextPageToken?: string }
  >;

  constructor(address: string, tlsDirectory: string) {
    const service = loadSync('docs v2/internal.proto')[
      'circleup.internal.v1.OrganizationService'
    ] as grpc.ServiceDefinition;
    const read = (name: string) => readFileSync(join(tlsDirectory, name + '.pem'));

    this.getMethod = service.GetOrganization as typeof this.getMethod;
    this.listMethod = service.ListOrganizations as typeof this.listMethod;
    this.client = new grpc.Client(
      address,
      grpc.credentials.createSsl(read('ca'), read('key'), read('cert')),
    );
  }

  get(id: string): Promise<Organization | undefined> {
    return new Promise((resolve, reject) => {
      this.client.makeUnaryRequest(
        this.getMethod.path,
        this.getMethod.requestSerialize,
        this.getMethod.responseDeserialize,
        { organizationId: id },
        { deadline: Date.now() + 1200 },
        (error, value) => {
          if (error?.code === grpc.status.NOT_FOUND) return resolve(undefined);
          if (error || !value || !validOrganization(value)) return reject(unavailable());
          resolve(value);
        },
      );
    });
  }

  async list(region = ''): Promise<Organization[]> {
    const organizations: Organization[] = [];
    let pageToken = '';
    for (let page = 0; page < 100; page += 1) {
      const result = await new Promise<{ organizations: Organization[]; nextPageToken?: string }>((resolve, reject) => {
        this.client.makeUnaryRequest(
          this.listMethod.path,
          this.listMethod.requestSerialize,
          this.listMethod.responseDeserialize,
          { region, pageSize: 100, pageToken },
          { deadline: Date.now() + 1200 },
          (error, value) => error || !value ? reject(unavailable()) : resolve(value),
        );
      });
      if (result.organizations.length > 100 || result.organizations.some(item =>
        !validOrganization(item))) {
        throw unavailable();
      }
      organizations.push(...result.organizations);
      if (!result.nextPageToken) return organizations;
      if (!/^[0-9a-f-]{36}$/i.test(result.nextPageToken)) throw unavailable();
      pageToken = result.nextPageToken;
    }
    throw unavailable();
  }

  close(): void {
    this.client.close();
  }
}

export function groupOrganizationCatalog(
  app: FastifyInstance,
  provided?: OrganizationCatalog,
): OrganizationCatalog {
  if (provided) return provided;

  const address = process.env.GROUPS_ADMIN_ORGANIZATION_TARGET;
  const tlsDirectory = process.env.GROUPS_ADMIN_ORGANIZATION_TLS_DIR;
  if (!address || !tlsDirectory) return unavailableCatalog();

  try {
    const client = new OrganizationCatalogClient(address, tlsDirectory);
    app.addHook('onClose', async () => client.close());
    return client;
  } catch {
    return unavailableCatalog();
  }
}
