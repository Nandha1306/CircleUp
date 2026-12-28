import * as grpc from '@grpc/grpc-js';
import { loadSync } from '@grpc/proto-loader';
import { X509Certificate } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type pg from 'pg';
import { findOrganization, organizationPage } from './catalog.js';

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const fingerprint = /^(?:[a-f0-9]{2}:){31}[a-f0-9]{2}$/i;

function allowedClients(): Set<string> {
  const configured = process.env.ADMIN_ORGANIZATION_GROUPS_CLIENT_FINGERPRINTS;
  if (!configured?.trim()) return new Set();
  const values = configured.split(',').map(value => value.trim());
  if (values.some(value => !fingerprint.test(value))) {
    throw new Error('Invalid organization RPC client fingerprint configuration');
  }
  return new Set(values.map(value => value.replaceAll(':', '').toUpperCase()));
}

function clientFingerprint(call: grpc.ServerUnaryCall<unknown, unknown>): string | undefined {
  try {
    const raw = call.getAuthContext().sslPeerCertificate?.raw;
    return raw ? new X509Certificate(raw).fingerprint256.replaceAll(':', '').toUpperCase() : undefined;
  } catch {
    return undefined;
  }
}

function invalid(message: string): Error {
  return Object.assign(new Error(message), { code: grpc.status.INVALID_ARGUMENT });
}

/** Start Admin's Groups-only organization metadata RPC with mandatory client mTLS. */
export async function startOrganizationRpc(pool: pg.Pool) {
  if (process.env.ADMIN_ORGANIZATION_RPC_ENABLED !== '1') return undefined;
  const tlsDirectory = process.env.ADMIN_ORGANIZATION_RPC_TLS_DIR ?? '/run/tls';
  const allowed = allowedClients();
  if (!allowed.size) throw new Error('Organization RPC requires a Groups client fingerprint allowlist');
  const local = process.env.CIRCLEUP_LOCAL === '1';
  const server = new grpc.Server();
  const service = loadSync('docs v2/internal.proto')[
    'circleup.internal.v1.OrganizationService'
  ] as grpc.ServiceDefinition;
  server.addService(service, {
    GetOrganization: async (
      call: grpc.ServerUnaryCall<{ organizationId: string }, unknown>,
      done: grpc.sendUnaryData<unknown>,
    ) => {
      const fingerprint = clientFingerprint(call);
      if (!fingerprint) return done({ code: grpc.status.UNAUTHENTICATED, message: 'Client certificate required' });
      if (!allowed.has(fingerprint)) return done({ code: grpc.status.PERMISSION_DENIED, message: 'Workload is not authorized' });
      const id = call.request.organizationId;
      if (typeof id !== 'string' || !uuid.test(id)) return done(invalid('Invalid organization id'));
      try {
        const organization = await findOrganization(pool, id);
        if (!organization) return done({ code: grpc.status.NOT_FOUND, message: 'Organization not found' });
        if (!uuid.test(organization.id) || !/^[A-Z]{2}$/.test(organization.region) || !organization.name.trim()) {
          return done({ code: grpc.status.DATA_LOSS, message: 'Organization metadata is invalid' });
        }
        done(null, organization);
      } catch {
        done({ code: grpc.status.UNAVAILABLE, message: 'Organization metadata unavailable' });
      }
    },
    ListOrganizations: async (
      call: grpc.ServerUnaryCall<{ region: string; pageSize: number; pageToken: string }, unknown>,
      done: grpc.sendUnaryData<unknown>,
    ) => {
      const fingerprint = clientFingerprint(call);
      if (!fingerprint) return done({ code: grpc.status.UNAUTHENTICATED, message: 'Client certificate required' });
      if (!allowed.has(fingerprint)) return done({ code: grpc.status.PERMISSION_DENIED, message: 'Workload is not authorized' });
      const region = call.request.region ?? '';
      const pageSize = call.request.pageSize || 100;
      const pageToken = call.request.pageToken ?? '';
      if ((region && !/^[A-Z]{2}$/.test(region)) || pageSize < 1 || pageSize > 100 ||
          (pageToken && !uuid.test(pageToken))) return done(invalid('Invalid organization page request'));
      try {
        const result = await organizationPage(pool, region, pageToken || undefined, pageSize + 1);
        const hasMore = result.length > pageSize;
        const organizations = hasMore ? result.slice(0, pageSize) : result;
        if (organizations.some(item => !uuid.test(item.id) || !/^[A-Z]{2}$/.test(item.region) || !item.name.trim())) {
          return done({ code: grpc.status.DATA_LOSS, message: 'Organization metadata is invalid' });
        }
        done(null, { organizations, nextPageToken: hasMore ? organizations.at(-1)!.id : '' });
      } catch {
        done({ code: grpc.status.UNAVAILABLE, message: 'Organization metadata unavailable' });
      }
    },
  });

  const credentials = grpc.ServerCredentials.createSsl(
    readFileSync(join(tlsDirectory, 'ca.pem')),
    [{
      private_key: readFileSync(join(tlsDirectory, 'key.pem')),
      cert_chain: readFileSync(join(tlsDirectory, 'cert.pem')),
    }],
    true,
  );
  const port = Number(process.env.ADMIN_ORGANIZATION_RPC_PORT ?? 9112);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('Invalid organization RPC port');
  }
  const host = local ? '127.0.0.1' : '0.0.0.0';
  const boundPort = await new Promise<number>((resolve, reject) =>
    server.bindAsync(host + ':' + port, credentials, (error, bound) =>
      error ? reject(error) : resolve(bound)),
  );
  return { server, port: boundPort };
}
