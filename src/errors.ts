/** An error the caller should see. The error handler in app.ts turns it into JSON. */
export class ApiError extends Error {
  constructor(
    readonly status: 400 | 401 | 404 | 409,
    message: string,
  ) {
    super(message);
  }
}
