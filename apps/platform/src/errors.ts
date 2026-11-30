/** Public errors never include SQL, credentials, uploaded configuration or internal paths. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

export function assertFound<T>(value: T | undefined): T {
  if (value === undefined) throw new ApiError(404, 'not_found', 'This item is unavailable.');
  return value;
}
