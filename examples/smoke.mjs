// End-to-end check against a running gateway, kept cheap: Gemini Flash, short replies,
// one knowledge document (deleted afterwards), a voice token (no call is placed), one
// embedding and one short spoken sentence. Images cost ~7 cents: only with SMOKE_IMAGES=1.
//   AI_GATEWAY_URL=http://localhost:8000 AI_GATEWAY_API_KEY=... pnpm smoke
import { AIGateway, collect, filePart } from "../dist/index.js";

const MODEL = "google/gemini-3.8-flash";
const gw = new AIGateway({
  baseUrl: process.env.AI_GATEWAY_URL ?? "http://localhost:8000",
  apiKey: process.env.AI_GATEWAY_API_KEY ?? process.env.AI_GATEWAY_KEY ?? "",
});
const step = (name, value) => console.log(`✓ ${name}`, value ?? "");

step("health", await gw.health());
const models = await gw.models();
step("models", `${models.models.length} models, default ${models.default_model}`);
step("agents", (await gw.agents.list()).map((a) => a.name).join(", "));

const chat = await gw.chat({ model: MODEL, max_tokens: 400, messages: [{ role: "user", content: "Reply with exactly: pong" }] });
step("chat", chat.message.content);

const streamed = await collect(gw.chatStream({ model: MODEL, max_tokens: 400, messages: [{ role: "user", content: "Count 1 to 3." }] }));
step("chat stream", streamed.text.trim());

const first = await gw.agents.invoke("general", { model: MODEL, input: "My codename is Bluebird. Just say OK." });
const second = await collect(
  gw.agents.stream("general", { model: MODEL, input: "What's my codename? One word.", thread_id: first.thread_id }),
);
step("agent thread memory", second.text.trim());

const note = await filePart(new TextEncoder().encode("The meeting room is called Saturn."), "text/plain", "note.txt");
const withFile = await gw.agents.invoke("general", {
  model: MODEL,
  input: [{ role: "user", content: [{ type: "text", text: "What is the meeting room called? One word." }, note] }],
});
step("agent with a file", withFile.output.trim());

const doc = await gw.knowledge.add({ title: "SDK smoke", text: "The office cat is named Pixel.", org_id: "smoke-org" });
let detail = await gw.knowledge.get(doc.id);
for (let i = 0; i < 30 && !["ready", "failed"].includes(detail.status); i++) {
  await new Promise((r) => setTimeout(r, 1000));
  detail = await gw.knowledge.get(doc.id);
}
const hits = await gw.knowledge.search({ query: "what is the cat called?", org_id: "smoke-org", top_k: 1 });
step("knowledge", `${detail.status}; top hit: ${hits.results[0]?.content ?? "none"}`);
await gw.knowledge.delete(doc.id);

const sorted = await gw.chatJson({
  model: MODEL,
  max_tokens: 600,
  tags: ["smoke"],
  messages: [{ role: "user", content: "Rate priority: 'Invoice overdue' and 'Lunch?'" }],
  name: "verdicts",
  schema: {
    type: "object",
    properties: {
      items: {
        type: "array",
        items: {
          type: "object",
          properties: { text: { type: "string" }, priority: { type: "string", enum: ["High", "Low"] } },
          required: ["text", "priority"],
          additionalProperties: false,
        },
      },
    },
    required: ["items"],
    additionalProperties: false,
  },
});
step("json output", sorted.data.items.map((i) => `${i.text}=${i.priority}`).join(", "));

const tasks = [];
const tooled = await gw.runTools({
  model: MODEL,
  max_tokens: 400,
  tags: ["smoke"],
  messages: [{ role: "user", content: "Add a task: call the dentist." }],
  tools: [{ name: "create_task", description: "Create a task", parameters: { type: "object", properties: { title: { type: "string" } }, required: ["title"] } }],
  handlers: { create_task: async ({ title }) => (tasks.push(title), { ok: true }) },
});
step("tool loop", `${tasks.join(", ")} -> ${tooled.response.message.content.trim().slice(0, 60)}`);

const thread = await gw.agents.thread("general", first.thread_id);
step("thread transcript", `${thread.messages.length} messages`);
await gw.agents.deleteThread("general", first.thread_id);
await gw.agents.deleteThread("general", withFile.thread_id);

const vectors = await gw.embeddings.create({ input: "hello", tags: ["smoke"] });
step("embeddings", `${vectors.dimensions} dimensions`);

const speech = await gw.audio.speech({ text: "Hello from the gateway." }).catch((e) => e);
step("speech", speech instanceof Error ? `skipped (${speech.message})` : `${speech.duration_seconds.toFixed(1)} s`);

if (process.env.SMOKE_IMAGES === "1") {
  const img = await gw.images.generate({ prompt: "A small red circle on white", aspect_ratio: "1:1", tags: ["smoke"] });
  step("image", img.images[0]?.path ?? img.images[0]?.url.slice(0, 40));
}

const report = await gw.usage.report({ group_by: "kind" }).catch((e) => e);
step("usage", report instanceof Error ? `skipped (${report.message})` : report.rows.map((r) => `${r.key}:${r.requests}`).join(", "));

const voice = await gw.voice.session({ org_id: "smoke-org" }).catch((e) => e);
step("voice token", voice instanceof Error ? `skipped (${voice.message})` : `room ${voice.room}`);

console.log("\nAll good.");
