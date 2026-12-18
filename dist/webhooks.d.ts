/**
 * Verifies a job webhook (and inbound-call reports): the gateway signs the raw body with
 * HMAC-SHA256 and your app's secret from `AI_GATEWAY_JOB_WEBHOOK_SECRETS`, and sends
 * `X-AI-Gateway-Signature: sha256=<hex>`. Web Crypto only: Node 20+, Deno, Bun, Workers.
 *
 *   const raw = await req.text();   // the exact bytes; never re-serialize parsed JSON
 *   if (!(await verifyWebhook(raw, req.headers.get("x-ai-gateway-signature"), secret))) {
 *     return new Response("bad signature", { status: 401 });
 *   }
 *   const event = JSON.parse(raw) as JobWebhookEvent;
 */
export declare const WEBHOOK_SIGNATURE_HEADER = "X-AI-Gateway-Signature";
/** True when `signatureHeader` is a valid signature of `rawBody` with `secret`. Never throws. */
export declare function verifyWebhook(rawBody: string | Uint8Array | ArrayBuffer, signatureHeader: string | null | undefined, secret: string): Promise<boolean>;
/** `sha256=<hex>` for `rawBody`: what the gateway sends. For tests of your webhook handler. */
export declare function signWebhook(rawBody: string | Uint8Array | ArrayBuffer, secret: string): Promise<string>;
