// Public failures deliberately omit database and provider connection details.
export class MediaError extends Error {
  /** HTTP status, stable error code and a safe message. */
  constructor(
    public status: number,
    public code: string,
    message: string
  ) {
    super(message);
  }
}
