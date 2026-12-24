/** Build an error that the calls error handler turns into a Problem response. */
export function fail(statusCode: number, code: string): never {
  throw Object.assign(new Error(code), { statusCode, code });
}
