import * as grpc from '@grpc/grpc-js';
import { loadSync } from '@grpc/proto-loader';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ExpenseError } from './errors.js';
export type Parent = {
    id: string;
    displayName: string;
};
/** Private mTLS client for current linked-parent lookups; never use this for general profile access. */
export function createGuardianClient() {
    const definition = loadSync('docs v2/internal.proto')['circleup.internal.v1.GuardianshipService'] as grpc.ServiceDefinition;
    const Client = grpc.makeGenericClientConstructor(definition, 'GuardianshipService');
    const local = process.env.CIRCLEUP_LOCAL === '1' && process.env.NODE_ENV !== 'production';
    const directory = process.env.EXPENSES_IDENTITY_TLS_DIR;
    const credentials = local && !directory ? grpc.credentials.createInsecure() : (() => {
        const path = directory ?? '/run/identity-tls';
        return grpc.credentials.createSsl(readFileSync(join(path, 'ca.pem')), readFileSync(join(path, 'key.pem')), readFileSync(join(path, 'cert.pem')));
    })();
    const client = new Client(process.env.EXPENSES_IDENTITY_TARGET ?? (local ? 'localhost:9101' : 'identity:9101'), credentials);
    function active(guardianId: string, childId: string): Promise<boolean> {
        return new Promise((resolve, reject) => client.CheckGuardian({ guardianId, childId }, { deadline: Date.now() + 1200 }, (error: grpc.ServiceError | null, reply: {
            active?: boolean;
        }) => {
            if (error)
                return reject(new ExpenseError(503, 'GUARDIANSHIP_UNAVAILABLE'));
            resolve(reply?.active === true);
        }));
    }
    function parents(childId: string): Promise<Parent[]> {
        return new Promise((resolve, reject) => client.ListParents({ childId }, { deadline: Date.now() + 1200 }, (error: grpc.ServiceError | null, reply: {
            parents?: {
                id: string;
                displayName: string;
            }[];
        }) => {
            if (error)
                return reject(new ExpenseError(503, 'GUARDIANSHIP_UNAVAILABLE'));
            const result = reply?.parents ?? [];
            if (!Array.isArray(result) || result.length > 2 || result.some(parent => !parent || typeof parent.id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(parent.id) ||
                typeof parent.displayName !== 'string' || !parent.displayName.trim() || parent.displayName.length > 120) ||
                new Set(result.map(parent => parent.id.toLowerCase())).size !== result.length) {
                return reject(new ExpenseError(503, 'GUARDIANSHIP_UNAVAILABLE'));
            }
            resolve(result.map(parent => ({ id: parent.id.toLowerCase(), displayName: parent.displayName.trim() })));
        }));
    }
    return { active, parents, ready: () => new Promise<void>((resolve, reject) => client.waitForReady(Date.now() + 1200, error => error ? reject(error) : resolve())), close: () => client.close() };
}
