/**
 * Keeps the Grok preview chrome (mobile view + Publish) alive across a GitHub import.
 *
 * The button lives in Grok, not in the app. It disappears when an import
 * overwrites the preview contract: host/port, the host bridge, or the
 * platform chrome. Snapshot those pieces, then repair after the download.
 *
 *   node scripts/guard-preview-chrome.mjs snapshot
 *   node scripts/guard-preview-chrome.mjs check
 *   node scripts/guard-preview-chrome.mjs repair
 */
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";

const ROOT = "/workspace";
const GUARD = join(ROOT, ".grok", "preview-chrome-guard");
const SNAP = join(GUARD, "snapshot");

/** Replaced wholesale. App screens are not in this list. */
const FILES = [
  "vite.config.ts",
  "startup.sh",
  "src/components/preview-host-bridge.tsx",
  "src/lib/preview-host-bridge.ts",
  "src/lib/preview-path-prefix.ts",
  "src/lib/preview-embedder-origin.ts",
  "scripts/grok-pwa-plugin.mjs",
  "scripts/grok-pwa-shared.mjs",
  "scripts/with-app-env.mjs",
  "scripts/app-env-plugin.mjs",
];

const TREES = ["public/__grok", "server"];

const SCRIPT_KEYS = ["dev", "build", "build:dev", "preview", "preview:restart", "preview:stop"];

const BRIDGE_IMPORT = `import { PreviewHostBridge } from "@/components/preview-host-bridge";`;
const REWRITE_IMPORT = `import { previewPathRewrite } from "@/lib/preview-path-prefix";`;

function walkFiles(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const abs = join(dir, name);
    if (statSync(abs).isDirectory()) walkFiles(abs, out);
    else out.push(abs);
  }
  return out;
}

function snapshot() {
  rmSync(SNAP, { recursive: true, force: true });
  mkdirSync(SNAP, { recursive: true });
  for (const rel of FILES) {
    const from = join(ROOT, rel);
    if (!existsSync(from)) {
      console.error(`missing, cannot snapshot: ${rel}`);
      process.exit(1);
    }
    const dest = join(SNAP, rel);
    mkdirSync(dirname(dest), { recursive: true });
    cpSync(from, dest);
  }
  for (const rel of TREES) {
    cpSync(join(ROOT, rel), join(SNAP, rel), { recursive: true });
  }
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  const scripts = {};
  for (const key of SCRIPT_KEYS) scripts[key] = pkg.scripts?.[key];
  writeFileSync(join(SNAP, "package-scripts.json"), JSON.stringify(scripts, null, 2) + "\n");
  console.log("snapshot ok");
}

function insertAfterLastImport(source, line) {
  const imports = [...source.matchAll(/^import .+$/gm)];
  if (imports.length === 0) return `${line}\n${source}`;
  const last = imports[imports.length - 1];
  const idx = last.index + last[0].length;
  return `${source.slice(0, idx)}\n${line}${source.slice(idx)}`;
}

function ensureRoot(source) {
  let next = source;
  const notes = [];
  if (!next.includes("PreviewHostBridge")) {
    next = insertAfterLastImport(next, BRIDGE_IMPORT);
    notes.push("added PreviewHostBridge import");
  } else if (!next.includes(`@/components/preview-host-bridge`)) {
    notes.push("PreviewHostBridge name exists but import path is not the platform bridge");
  }
  if (!next.includes("<PreviewHostBridge")) {
    if (/<body[\s>]/.test(next)) {
      next = next.replace(/<body([^>]*)>/, "<body$1>\n        <PreviewHostBridge />");
      notes.push("mounted PreviewHostBridge");
    } else {
      notes.push("BLOCKED: __root.tsx has no <body> to mount the bridge");
    }
  }
  if (!next.includes("viewport")) {
    if (/meta:\s*\[/.test(next)) {
      next = next.replace(
        /meta:\s*\[/,
        `meta: [\n      { name: "viewport", content: "width=device-width, initial-scale=1" },`,
      );
      notes.push("restored viewport meta");
    } else {
      notes.push("BLOCKED: no meta list for the viewport tag");
    }
  }
  return { next, notes };
}

function ensureRouter(source) {
  let next = source;
  const notes = [];
  if (!next.includes("previewPathRewrite")) {
    next = insertAfterLastImport(next, REWRITE_IMPORT);
    notes.push("added previewPathRewrite import");
  }
  if (!next.includes("rewrite: previewPathRewrite()")) {
    if (/createRouter\(\{/.test(next)) {
      next = next.replace(/createRouter\(\{/, "createRouter({\n    rewrite: previewPathRewrite(),");
      notes.push("restored preview path rewrite");
    } else {
      notes.push("BLOCKED: router has no createRouter({");
    }
  }
  if (!next.includes("export function getRouter")) {
    notes.push("BLOCKED: router is missing export function getRouter()");
  }
  return { next, notes };
}

function restoreProtected() {
  const notes = [];
  for (const rel of FILES) {
    const live = join(ROOT, rel);
    const saved = join(SNAP, rel);
    if (!existsSync(saved)) continue;
    const savedText = readFileSync(saved);
    const drifted = !existsSync(live) || !readFileSync(live).equals(savedText);
    if (drifted) {
      mkdirSync(dirname(live), { recursive: true });
      cpSync(saved, live);
      notes.push(`restored ${rel}`);
    }
  }
  for (const rel of TREES) {
    const saved = join(SNAP, rel);
    if (!existsSync(saved)) continue;
    const liveRoot = join(ROOT, rel);
    for (const abs of walkFiles(saved)) {
      const relFile = relative(saved, abs);
      const live = join(liveRoot, relFile);
      const savedText = readFileSync(abs);
      const drifted = !existsSync(live) || !readFileSync(live).equals(savedText);
      if (drifted) {
        mkdirSync(dirname(live), { recursive: true });
        cpSync(abs, live);
        notes.push(`restored ${rel}/${relFile}`);
      }
    }
  }
  return notes;
}

function repairPackageScripts() {
  const saved = JSON.parse(readFileSync(join(SNAP, "package-scripts.json"), "utf8"));
  const pkgPath = join(ROOT, "package.json");
  const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
  pkg.scripts ??= {};
  const notes = [];
  for (const key of SCRIPT_KEYS) {
    if (!saved[key]) continue;
    if (pkg.scripts[key] !== saved[key]) {
      pkg.scripts[key] = saved[key];
      notes.push(`restored npm script ${key}`);
    }
  }
  if (notes.length) writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + "\n");
  return notes;
}

function repairText(rel, ensure) {
  const abs = join(ROOT, rel);
  if (!existsSync(abs)) return [`BLOCKED: missing ${rel}`];
  const source = readFileSync(abs, "utf8");
  const { next, notes } = ensure(source);
  if (next !== source) writeFileSync(abs, next);
  return notes;
}

function report(notes) {
  const blocked = notes.filter((n) => n.startsWith("BLOCKED"));
  if (notes.length === 0) console.log("preview chrome intact");
  else for (const note of notes) console.log(note);
  if (blocked.length) process.exit(1);
}

function selftest() {
  const brokenRoot = `import { createRootRoute } from "@tanstack/react-router";
export const Route = createRootRoute({
  head: () => ({ meta: [{ title: "App" }] }),
  component: () => (
    <html>
      <body>
        <main>Экран</main>
      </body>
    </html>
  ),
});
`;
  const fixedRoot = ensureRoot(brokenRoot);
  if (!fixedRoot.next.includes("<PreviewHostBridge />")) throw new Error("bridge not mounted");
  if (!fixedRoot.next.includes("preview-host-bridge")) throw new Error("bridge import missing");
  if (!fixedRoot.next.includes("viewport")) throw new Error("viewport missing");
  if (!fixedRoot.next.includes("<main>Экран</main>")) throw new Error("app screen was rewritten");

  const brokenRouter = `import { createRouter } from "@tanstack/react-router";
export function getRouter() {
  return createRouter({ routeTree });
}
`;
  const fixedRouter = ensureRouter(brokenRouter);
  if (!fixedRouter.next.includes("rewrite: previewPathRewrite()")) throw new Error("rewrite missing");
  if (!fixedRouter.next.includes("export function getRouter")) throw new Error("getRouter dropped");
  console.log("selftest ok");
}

const cmd = process.argv[2] || "check";
if (!existsSync(join(SNAP, "package-scripts.json")) && cmd !== "snapshot" && cmd !== "selftest") {
  console.error("no snapshot yet — run snapshot first");
  process.exit(1);
}

if (cmd === "snapshot") snapshot();
else if (cmd === "selftest") selftest();
else if (cmd === "repair") {
  const notes = [
    ...restoreProtected(),
    ...repairPackageScripts(),
    ...repairText("src/routes/__root.tsx", ensureRoot),
    ...repairText("src/router.tsx", ensureRouter),
  ];
  report(notes);
} else if (cmd === "check") {
  const notes = [];
  for (const rel of FILES) {
    const live = join(ROOT, rel);
    const saved = join(SNAP, rel);
    if (!existsSync(live) || !readFileSync(live).equals(readFileSync(saved))) notes.push(`drift ${rel}`);
  }
  const root = existsSync(join(ROOT, "src/routes/__root.tsx"))
    ? readFileSync(join(ROOT, "src/routes/__root.tsx"), "utf8")
    : "";
  if (!root.includes("<PreviewHostBridge")) notes.push("drift __root missing PreviewHostBridge");
  if (!root.includes("viewport")) notes.push("drift __root missing viewport");
  const router = existsSync(join(ROOT, "src/router.tsx"))
    ? readFileSync(join(ROOT, "src/router.tsx"), "utf8")
    : "";
  if (!router.includes("rewrite: previewPathRewrite()")) notes.push("drift router missing preview rewrite");
  if (!router.includes("export function getRouter")) notes.push("drift router missing getRouter");
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  const saved = JSON.parse(readFileSync(join(SNAP, "package-scripts.json"), "utf8"));
  for (const key of SCRIPT_KEYS) {
    if (pkg.scripts?.[key] !== saved[key]) notes.push(`drift npm script ${key}`);
  }
  const vite = readFileSync(join(ROOT, "vite.config.ts"), "utf8");
  if (!vite.includes('host: "0.0.0.0"') || !vite.includes("port: 8080") || !vite.includes("grokPwaPlugin()")) {
    notes.push("drift vite preview contract");
  }
  if (notes.length) {
    for (const note of notes) console.log(note);
    process.exit(1);
  }
  console.log("preview chrome intact");
} else {
  console.error("use snapshot, check, or repair");
  process.exit(1);
}
