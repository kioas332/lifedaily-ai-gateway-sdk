#!/usr/bin/env node
// Builds the SDK and copies the compiled ESM (dist/*.js + *.d.ts) and a VERSION file into a
// directory, so an app can commit a pinned copy, e.g. for Supabase Edge Functions (Deno):
//
//   pnpm vendor ../../../life-os/supabase/functions/_shared/ai-gateway
//   import { AIGateway } from "../_shared/ai-gateway/index.js";
//
// Flags: --no-build (copy the current dist as is).
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const build = !args.includes("--no-build");
const target = args.find((a) => !a.startsWith("--"));
if (!target) {
  console.error("Usage: pnpm vendor <target-dir> [--no-build]");
  process.exit(1);
}
// pnpm runs scripts in the package directory; resolve the target from where it was invoked.
const out = resolve(process.env.INIT_CWD ?? process.cwd(), target);
if (out === root || out.startsWith(join(root, "src")) || out.startsWith(join(root, "dist"))) {
  console.error(`Refusing to vendor into the SDK itself: ${out}`);
  process.exit(1);
}

if (build) {
  const tsc = join(root, "node_modules", "typescript", "bin", "tsc");
  rmSync(join(root, "dist"), { recursive: true, force: true });
  const res = spawnSync(process.execPath, [tsc, "-p", join(root, "tsconfig.json")], { stdio: "inherit" });
  if (res.status !== 0) process.exit(res.status ?? 1);
}

const dist = join(root, "dist");
const files = readdirSync(dist).filter((f) => f.endsWith(".js") || (f.endsWith(".d.ts") && !f.endsWith(".map")));
if (!files.length) {
  console.error("dist/ is empty: run without --no-build");
  process.exit(1);
}

mkdirSync(out, { recursive: true });
// Remove only what an earlier vendor run wrote, so other files in the directory survive.
for (const f of readdirSync(out)) {
  if (f.endsWith(".js") || f.endsWith(".d.ts") || f === "VERSION") rmSync(join(out, f));
}

const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
for (const f of files) {
  // Source maps aren't copied, so drop the comments that point at them.
  const text = readFileSync(join(dist, f), "utf8").replace(/\n\/\/# sourceMappingURL=.*$/m, "\n");
  writeFileSync(join(out, f), text);
}
writeFileSync(
  join(out, "VERSION"),
  [
    `${pkg.name}@${pkg.version}`,
    `vendored ${new Date().toISOString()} from ai-gateway/sdk/typescript (pnpm vendor)`,
    "Do not edit these files; re-run pnpm vendor to update them.",
    "",
  ].join("\n"),
);
console.log(`Vendored ${pkg.name}@${pkg.version} (${files.length} files) into ${out}`);
if (!existsSync(join(out, "index.js"))) process.exit(1);
