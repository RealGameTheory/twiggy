/** Every refusal the commerce core can make has a stable machine-readable code. */
export type ErrorCode =
  | "UNAUTHENTICATED"
  | "VALIDATION"
  | "NOT_FOUND"
  | "EMAIL_TAKEN"
  | "BAD_CREDENTIALS"
  | "ALLERGEN_BLOCKED"
  | "DIET_BLOCKED"
  | "RESTAURANT_CLOSED"
  | "CART_EMPTY"
  | "CART_RESTAURANT_MISMATCH"
  | "QUANTITY_LIMIT"
  | "CONFIRMATION_REQUIRED"
  | "CONFIRMATION_INVALID"
  | "CONFIRMATION_EXPIRED"
  | "CONFIRMATION_USED"
  | "CART_CHANGED"
  | "ORDER_NOT_CANCELLABLE"
  | "USER_CONFIRMATION_MISSING"
  | "RATE_LIMITED"
  | "FORBIDDEN"
  | "GROUP_CLOSED";

const STATUS: Partial<Record<ErrorCode, number>> = {
  UNAUTHENTICATED: 401,
  NOT_FOUND: 404,
  EMAIL_TAKEN: 409,
  BAD_CREDENTIALS: 401,
  RATE_LIMITED: 429,
  FORBIDDEN: 403,
};

export class AppError extends Error {
  code: ErrorCode;
  details?: Record<string, unknown>;
  constructor(code: ErrorCode, message: string, details?: Record<string, unknown>) {
    super(message);
    this.code = code;
    this.details = details;
  }
  get status() {
    return STATUS[this.code] ?? (this.code === "VALIDATION" ? 400 : 409);
  }
  toJSON() {
    return { code: this.code, message: this.message, ...(this.details ? { details: this.details } : {}) };
  }
}
