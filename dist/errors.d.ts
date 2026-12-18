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
export declare class AIGatewayError extends Error {
    readonly status: number;
    readonly body: unknown;
    constructor(message: string, status: number, body: unknown, options?: AIGatewayErrorOptions);
    /** Set when the person's Life Daily privacy choices refused the call. Show `message`. */
    readonly privacyReason?: PrivacyReason;
    /** Seconds the gateway asked to wait (`Retry-After`), when it said. */
    readonly retryAfter?: number;
    /** 401: the API key is missing, wrong or revoked; or the Life Daily token is invalid. */
    get isAuthError(): boolean;
    /**
     * 429 because your app spent its daily AI budget. It resets at midnight UTC (`retryAfter`
     * says when). The SDK never retries these; show a "try again tomorrow" state instead.
     */
    get isBudgetExceeded(): boolean;
    /**
     * Worth retrying soon: unreachable, rate limited, or the gateway/upstream was unavailable.
     * False for a spent daily budget (`isBudgetExceeded`), which lasts until midnight UTC.
     */
    get isRetryable(): boolean;
}
/** An `error` event in a stream, thrown by `collect()`. */
export declare class AIGatewayStreamError extends AIGatewayError {
    constructor(message: string);
}
/**
 * A job (or phone call) that `jobs.wait()`, `calls.wait()` or a helper like `video.generate()`
 * was waiting for ended without succeeding, or the wait timed out. `job` is the last state
 * seen. A timeout leaves the job running: wait again, or `jobs.cancel(id)`.
 */
export declare class AIGatewayJobError extends AIGatewayError {
    readonly reason: "failed" | "cancelled" | "timeout";
    readonly job: unknown;
    constructor(message: string, reason: "failed" | "cancelled" | "timeout", job: unknown);
}
export declare function toError(status: number, body: unknown, headers?: Headers): AIGatewayError;
