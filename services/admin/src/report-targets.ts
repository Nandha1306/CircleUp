import * as grpc from '@grpc/grpc-js';
import { loadSync } from '@grpc/proto-loader';
import type { FastifyInstance } from 'fastify';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CheckReportTarget } from './reports.js';

/** Not configured, or Groups not answering, accepts the report: losing a real one is worse. */
export function groupsReportTargets(app: FastifyInstance): CheckReportTarget | undefined {
  const address = process.env.ADMIN_REPORT_GROUPS_TARGET;
  const directory = process.env.ADMIN_REPORT_GROUPS_TLS_DIR;
  if (!address || !directory) return undefined;

  const service = loadSync('docs v2/internal.proto')[
    'circleup.internal.v1.MembershipService'
  ] as grpc.ServiceDefinition;
  const method = service.CheckReportTarget;
  const read = (file: string) => readFileSync(join(directory, file));
  const client = new grpc.Client(address, grpc.credentials.createSsl(
    read('ca.pem'), read('key.pem'), read('cert.pem'),
  ));
  app.addHook('onClose', async () => client.close());

  return (reporterId, targetType, targetId) => new Promise(resolve => client.makeUnaryRequest(
    method.path, method.requestSerialize, method.responseDeserialize,
    { reporterId, targetType, targetId }, { deadline: Date.now() + 1500 },
    (error, result) => {
      if (error) app.log.warn('Report target check unavailable');
      resolve(error ? true : (result as { exists?: boolean }).exists === true);
    },
  ));
}
