/**
 * TypeScript SDK for the LifeDaily AI Gateway (LifeOS, LCS).
 *
 *   import { AIGateway, collect, filePart } from "@lifedaily/ai-gateway";
 *   const gateway = new AIGateway({ baseUrl, apiKey: process.env.AI_GATEWAY_API_KEY! });
 *
 * Server-side only: the API key is a secret. See README.md.
 */
export {
  AIGateway,
  SDK_VERSION,
  toolResult,
  type AIGatewayOptions,
  type ChatJsonRequest,
  type ChatJsonResult,
  type RequestOptions,
  type RunToolsRequest,
  type RunToolsResult,
  type ToolHandler,
  type ToolStep,
} from "./client.js";
export { AIGatewayError, AIGatewayStreamError, type AIGatewayErrorOptions, type PrivacyReason } from "./errors.js";
export { collect, filePart, toBase64 } from "./files.js";
export type * from "./types.js";
