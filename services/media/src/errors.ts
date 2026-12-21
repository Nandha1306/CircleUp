// Public failures deliberately omit database and provider connection details.
export class MediaError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}
