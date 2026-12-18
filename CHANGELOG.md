# Changelog

## 0.3.1

- `account.history()`, `account.deleteHistory()`, `account.deleteData()` (`/v1/account/*`): a
  person's saved AI conversations and all their AI data, for Life Daily Account. They need the
  `life-daily-id` key and `asUser(token)`; without a token they reject before sending. All three
  are retried (deleting is safe to repeat). Types `AccountHistory`, `AccountDataDeleted`.

## 0.3.0

- Chat tools: `tools`, `tool_choice`, `role: "tool"` messages with `tool_call_id`, and
  `tool_calls` on assistant messages (`ToolCall {id, name, arguments}`). `content` is optional
  (defaults to "").
- `runTools({ ...chat, handlers, maxSteps })`: runs the chat, your handlers and the follow-up
  calls until the model answers (default 5 calls). A tool without a handler stops the loop with
  `stop_reason: "approval"` and `pending_tool_calls`; answer them with `toolResult(call, value)`
  and call `runTools` again with `messages`.
- JSON output: `response_format` (`json_object` or `json_schema`), `ChatResponse.data`, and
  `chatJson<T>({ ...chat, schema, name })` returning `{ data, response }` (throws
  `AIGatewayError` when no JSON came back).
- `web_search` on chat; attribution `org_id`, `user_id`, `tags` on chat, images, embeddings and
  audio; `instructions` and `tags` on agent runs. `Usage.cost` (USD, or null).
- Voice calls match agent runs: `instructions` and `tags` on `voice.session`; the call's usage
  row carries its `user_id` (the token's person with `asUser`), `org_id` and `tags`.
- Stream `done` events carry `finish_reason`, `tool_calls` and `data`; `collect()` returns them.
- New: `images.generate`, `embeddings.create`, `audio.transcribe`, `audio.speech`,
  `agents.thread(name, id)`, `agents.deleteThread(name, id)`, `usage.report({ since, until,
  group_by })`. Embeddings, thread reads/deletes and usage are retried; images and audio never.
- Daily budget: a 429 for a spent budget is never retried. `AIGatewayError.isBudgetExceeded`,
  `retryAfter` (seconds); `isRetryable` is false for a spent budget.
- `pnpm vendor <dir>`: builds and copies the ESM build (`*.js`, `*.d.ts`) plus a `VERSION` file
  into a directory, for a pinned copy in Supabase Edge Functions (Deno).

## 0.2.1

- `AIGatewayError.privacyReason` (`"ai_disabled" | "app_blocked"`): set when a call made with
  `asUser(token)` is refused because the person turned AI off for their account or for this
  app in Life Daily Account. Show `message`, which says where they can change it.
- Chat calls (`chat`, `chatStream`) made with `asUser(token)` now follow the person's AI privacy
  choices too (the token was already sent; the gateway now reads it there).

## 0.2.0

- Split into modules (`client`, `types`, `errors`, `sse`, `files`); same public API.
- Retries with backoff (and `Retry-After`) for calls that are safe to repeat: reads, deletes,
  knowledge search, voice tokens. Agent runs, chats and uploads are never retried.
- Per-attempt timeout (`timeoutMs`); for streams it covers connecting only.
- Refuses to run in a browser (the API key would be public) unless `dangerouslyAllowBrowser`.
- `collect(stream)` gathers a run's text, images, tool calls, plan, thread id and usage.
- `filePart(bytes | Blob, type, name)` builds a file attachment.
- `knowledge.namespaces()`; `fileUrl(path)` for fresh links to stored images.
- `AIGatewayError.isAuthError` / `isRetryable`; status 0 when the gateway is unreachable.
- Image events carry `path` (Supabase Storage); `url` is a signed link that expires.
- Sends `X-AI-Gateway-SDK: typescript/<version>`.

## 0.1.0

- First version: chat, agents (invoke/stream), voice sessions, knowledge base, Life Daily tokens.
