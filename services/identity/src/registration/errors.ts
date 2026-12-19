// Expected business failures carry only safe client-facing details; raw provider errors stay private.
export class IdentityError extends Error {
  /** Attach the HTTP mapping without coupling business logic to Fastify. */
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}
