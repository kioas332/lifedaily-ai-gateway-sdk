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
export const WEBHOOK_SIGNATURE_HEADER = "X-AI-Gateway-Signature";

const encoder = new TextEncoder();

/** True when `signatureHeader` is a valid signature of `rawBody` with `secret`. Never throws. */
export async function verifyWebhook(
  rawBody: string | Uint8Array | ArrayBuffer,
  signatureHeader: string | null | undefined,
  secret: string,
): Promise<boolean> {
  if (!signatureHeader || !secret) return false;
  const match = /^sha256=([0-9a-fA-F]{64})$/.exec(signatureHeader.trim());
  if (!match) return false;
  const signature = hexToBytes(match[1]!);
  const body = typeof rawBody === "string" ? encoder.encode(rawBody) : new Uint8Array(rawBody);
  try {
    const key = await crypto.subtle.importKey(
      "raw",
      encoder.encode(secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["verify"],
    );
    // subtle.verify compares in constant time.
    return await crypto.subtle.verify("HMAC", key, signature, body);
  } catch {
    return false;
  }
}

/** `sha256=<hex>` for `rawBody`: what the gateway sends. For tests of your webhook handler. */
export async function signWebhook(rawBody: string | Uint8Array | ArrayBuffer, secret: string): Promise<string> {
  const body = typeof rawBody === "string" ? encoder.encode(rawBody) : new Uint8Array(rawBody);
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, body));
  return `sha256=${Array.from(mac, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

function hexToBytes(hex: string): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}
