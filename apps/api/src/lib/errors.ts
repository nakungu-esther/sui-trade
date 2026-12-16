import { ZodError, type ZodIssue } from "zod";

export class AppError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = "AppError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function isUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && (error as { code?: string }).code === "P2002";
}

export function validationDetails(error: ZodError): Array<{ path: string; message: string }> {
  return error.issues.map((issue: ZodIssue) => ({
    path: issue.path.join("."),
    message: issue.message,
  }));
}
