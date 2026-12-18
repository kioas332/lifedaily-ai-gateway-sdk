/**
 * Why a call made with a Life Daily token was refused (403, `X-Life-Daily-Reason`):
 * - `ai_disabled`: the person turned AI off for their account (Life Daily Account, Data & privacy)
 * - `app_blocked`: the person turned AI off for this app (Life Daily Account, Linked apps)
 */
export type PrivacyReason = "ai_disabled" | "app_blocked";

export interface AIGatewayErrorOptions {
  cause?: unknown;
  privacyReason?: PrivacyReason;
  /** Seconds from the `Retry-After` header. */
  retryAfter?: number;
}

/** Every failed call throws this. `status` is 0 when the gateway couldn't be reached. */
export class AIGatewayError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body: unknown,
    options?: AIGatewayErrorOptions,
  ) {
    super(message, options);
    this.name = "AIGatewayError";
    this.privacyReason = options?.privacyReason;
    this.retryAfter = options?.retryAfter;
  }

  /** Set when the person's Life Daily privacy choices refused the call. Show `message`. */
  readonly privacyReason?: PrivacyReason;

  /** Seconds the gateway asked to wait (`Retry-After`), when it said. */
  readonly retryAfter?: number;

  /** 401: the API key is missing, wrong or revoked; or the Life Daily token is invalid. */
  get isAuthError(): boolean {
    return this.status === 401;
  }

  /**
   * 429 because your app spent its daily AI budget. It resets at midnight UTC (`retryAfter`
   * says when). The SDK never retries these; show a "try again tomorrow" state instead.
   */
  get isBudgetExceeded(): boolean {
    return this.status === 429 && isBudgetBody(this.body);
  }

  /**
   * Worth retrying soon: unreachable, rate limited, or the gateway/upstream was unavailable.
   * False for a spent daily budget (`isBudgetExceeded`), which lasts until midnight UTC.
   */
  get isRetryable(): boolean {
    if (this.isBudgetExceeded) return false;
    return this.status === 0 || this.status === 429 || this.status >= 500;
  }
}

/** An `error` event in a stream, thrown by `collect()`. */
export class AIGatewayStreamError extends AIGatewayError {
  constructor(message: string) {
    super(`AI Gateway stream error: ${message}`, 200, { message });
    this.name = "AIGatewayStreamError";
  }
}

/**
 * A job (or phone call) that `jobs.wait()`, `calls.wait()` or a helper like `video.generate()`
 * was waiting for ended without succeeding, or the wait timed out. `job` is the last state
 * seen. A timeout leaves the job running: wait again, or `jobs.cancel(id)`.
 */
export class AIGatewayJobError extends AIGatewayError {
  constructor(
    message: string,
    readonly reason: "failed" | "cancelled" | "timeout",
    readonly job: unknown,
  ) {
    super(message, 200, job);
    this.name = "AIGatewayJobError";
  }
}

function detailOf(body: unknown): unknown {
  return body && typeof body === "object" && "detail" in body ? (body as { detail: unknown }).detail : body;
}

/** The gateway's budget refusal: detail "This app reached its daily AI budget ($x). ...". */
function isBudgetBody(body: unknown): boolean {
  if (body && typeof body === "object") {
    const code = (body as { code?: unknown }).code ?? (detailOf(body) as { code?: unknown } | null)?.code;
    if (code === "budget_exceeded") return true;
  }
  const detail = detailOf(body);
  const text = typeof detail === "string" ? detail : JSON.stringify(detail ?? "");
  return /budget/i.test(text);
}

export function toError(status: number, body: unknown, headers?: Headers): AIGatewayError {
  const detail = detailOf(body);
  const message = typeof detail === "string" ? detail : JSON.stringify(detail ?? null);
  const reason = headers?.get("x-life-daily-reason");
  const privacyReason = reason === "ai_disabled" || reason === "app_blocked" ? reason : undefined;
  const retryHeader = headers?.get("retry-after");
  const seconds = retryHeader ? Number(retryHeader) : NaN;
  return new AIGatewayError(`AI Gateway ${status}: ${message}`, status, body, {
    privacyReason,
    retryAfter: Number.isFinite(seconds) ? seconds : undefined,
  });
}
