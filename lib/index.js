import { defineTool } from "@deepseek-ai/dsh-tools";
import { settingsNamespace, installSettingsSection } from "@deepseek-ai/dsh-settings";
import z from "@deepseek-ai/schemastery";
import { execFile, spawn } from "node:child_process";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, dirname } from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

const execFileAsync = promisify(execFile);

const __dirname = dirname(fileURLToPath(import.meta.url));
const WORKER_PY = join(__dirname, "..", "worker", "agent_voice_worker.py");

const name = "agent-voice";
const inject = ["tools", "settings"];

const NS = settingsNamespace("agent-voice");
const ACTION_NS = settingsNamespace("agent-voice-action");
const STATUS_NS = settingsNamespace("agent-voice-status");

const DSH_HOME = process.env.DSH_HOME ?? join(homedir(), ".dsh");
const SHARED_VENV = join(DSH_HOME, "voice-studio-venv"); // reuse the installed XTTS/Piper venv
const VENV_DIR = join(DSH_HOME, "agent-voice-venv");
const WORKER_URL = "http://127.0.0.1:7863";
const PYTHON = process.env.PYTHON ?? "/opt/homebrew/opt/python@3.11/bin/python3.11";

const SCHEMA = z.object({
  enabled: z.boolean(),
  voice: z.string(),
  language: z.string(),
  announceTasks: z.boolean(),
  announceAttention: z.boolean(),
  volume: z.number(),
});

const DEFAULTS = {
  enabled: true,
  voice: "jirka",
  language: "cs",
  announceTasks: true,
  announceAttention: true,
  volume: 1.0,
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let workerProcess = null;

async function ensureWorker() {
  let venvPython = join(SHARED_VENV, "bin", "python3");
  if (!existsSync(venvPython)) {
    // Fallback: build a lightweight venv with Piper only (XTTS stays optional).
    if (!existsSync(join(VENV_DIR, "bin", "python3"))) {
      await execFileAsync(PYTHON, ["-m", "venv", VENV_DIR], { timeout: 300000 });
    }
    venvPython = join(VENV_DIR, "bin", "python3");
    const marker = join(VENV_DIR, ".deps-installed");
    if (!existsSync(marker)) {
      await execFileAsync(join(VENV_DIR, "bin", "pip"), ["install", "piper-tts"], {
        timeout: 900000,
        maxBuffer: 20 * 1024 * 1024,
      });
      await writeFile(marker, String(Date.now()));
    }
  }
  if (!workerProcess || workerProcess.exitCode !== null) {
    workerProcess = spawn(venvPython, [WORKER_PY], { detached: false, stdio: "ignore" });
    workerProcess.unref?.();
  }
  for (let i = 0; i < 120; i++) {
    try {
      const r = await fetch(`${WORKER_URL}/health`, { signal: AbortSignal.timeout(3000) });
      if (r.ok) return;
    } catch {
      /* not up yet */
    }
    await sleep(1000);
  }
  throw new Error("agent-voice worker did not become healthy on " + WORKER_URL);
}

async function postWorker(path, body) {
  const r = await fetch(`${WORKER_URL}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok || data.ok !== true) {
    throw new Error(`agent-voice worker ${path}: ${data.error ?? ("HTTP " + r.status)}`);
  }
  return data;
}

function apply(ctx) {
  let source = () => ({ ...DEFAULTS });
  installSettingsSection(ctx, NS, SCHEMA, DEFAULTS, {
    setSource: (current) => { source = () => ({ ...DEFAULTS, ...(current ?? {}) }); },
    onChange: () => {},
  });

  ctx.settings.register(STATUS_NS, z.object({ json: z.string() }), { base: {} });
  const actionScope = ctx.settings.register(ACTION_NS, z.object({
    requestId: z.string(),
    request: z.string(),
    responseId: z.string(),
    response: z.string(),
  }), { base: {} });

  async function synthesize(text, voice, language) {
    const res = await postWorker("/tts", { text, voice, language });
    const bytes = await readFile(res.audio);
    return "data:audio/wav;base64," + Buffer.from(bytes).toString("base64");
  }

  async function announce(kind, text) {
    const cfg = source();
    if (!cfg.enabled) return { ok: false, skipped: "disabled" };
    const dataUrl = await synthesize(text, cfg.voice, cfg.language);
    const payload = {
      id: String(Date.now()) + "-" + Math.random().toString(36).slice(2),
      kind,
      text,
      voice: cfg.voice,
      volume: cfg.volume,
      dataUrl,
      at: Date.now(),
    };
    await ctx.settings.replace(STATUS_NS, { json: JSON.stringify(payload) });
    return { ok: true, kind, text };
  }

  async function runAction(req) {
    const cfg = source();
    const a = req.action;

    if (a === "status") {
      return {
        enabled: cfg.enabled,
        voice: cfg.voice,
        language: cfg.language,
        announceTasks: cfg.announceTasks,
        announceAttention: cfg.announceAttention,
        volume: cfg.volume,
      };
    }

    if (a === "voices") {
      await ensureWorker();
      return postWorker("/voices", {});
    }

    if (!cfg.enabled && a !== "status") {
      return { ok: false, skipped: "agent voice je vypnutý" };
    }

    if (a === "speak") {
      if (!req.text) throw new Error("speak requires text");
      return announce("speak", req.text);
    }
    if (a === "attention") {
      const text = req.text || "Potřebuji tě u počítače.";
      return announce("attention", text);
    }
    if (a === "test") {
      const text = req.text || "Ahoj, tady agent. Test hlasu proběhl úspěšně.";
      return announce("test", text);
    }
    throw new Error("unknown action: " + a);
  }

  let lastRequestId = null;
  actionScope.watch(() => {
    const v = actionScope.get();
    if (!v || !v.requestId || v.requestId === lastRequestId) return;
    lastRequestId = v.requestId;
    let req;
    try { req = JSON.parse(v.request); } catch { return; }
    runAction(req).then(
      (result) => ctx.settings.replace(ACTION_NS, { ...v, responseId: v.requestId, response: JSON.stringify({ ok: true, result }) }),
      (error) => ctx.settings.replace(ACTION_NS, { ...v, responseId: v.requestId, response: JSON.stringify({ ok: false, error: String(error?.message ?? error) }) }),
    );
  });

  // Automatic announcements (fire-and-forget, guarded by settings).
  ctx.on("subagent/end", () => {
    const cfg = source();
    if (!cfg.enabled || !cfg.announceTasks) return;
    announce("task", "Dílčí úkol dokončen.").catch(() => {});
  });
  ctx.on("workflow/end", () => {
    const cfg = source();
    if (!cfg.enabled || !cfg.announceTasks) return;
    announce("task", "Práce dokončena.").catch(() => {});
  });
  // Attention: when the agent must ask the user for a decision. We observe the
  // approval waterfall without blocking it — we always pass control through.
  ctx.on("approval/request", (req, next) => {
    try {
      const cfg = source();
      if (cfg.enabled && cfg.announceAttention) {
        announce("attention", "Potřebuji tě u počítače.").catch(() => {});
      }
    } catch {}
    return next();
  });

  // Keep spoken output short and silent about reasoning.
  const sp = ctx.get("systemPrompt");
  if (sp) {
    sp.section({
      name: "agent-voice",
      order: 400,
      text:
        "Mluvíš nahlas přes nástroj dsh_agent_voice. Použij ho POUZE k oznámení " +
        "dokončeného úkolu (action='speak') nebo k žádosti o pozornost uživatele " +
        "(action='attention'). NIKDY nečti nahlas své úvahy, průběžné kroky ani " +
        "dílčí mezivýsledky. Hlasové zprávy udržuj krátké (jedna věta).",
    });
  }

  ctx.tools.register(defineTool({
    name: "dsh_agent_voice",
    description:
      "Speak aloud to the user (local TTS, Czech/English). Use it ONLY to announce a " +
      "completed task ('speak') or to request the user's attention ('attention'). " +
      "NEVER narrate reasoning, progress, or interim results. Keep spoken messages short. " +
      "Also 'status' (config) and 'voices' (available voices) and 'test'.",
    parameters: {
      action: { type: "string", required: true, description: "speak | attention | test | status | voices." },
      text: { type: "string", description: "Text to speak (speak/attention/test)." },
    },
    output: { schema: { type: "string" }, render: (_a, v) => [{ type: "text", text: v }] },
    async execute(args) {
      try {
        return JSON.stringify(await runAction(args));
      } catch (error) {
        return `dsh_agent_voice failed: ${error.message}`;
      }
    },
  }));

  ctx.effect(() => () => {
    if (workerProcess && workerProcess.exitCode === null) workerProcess.kill();
  });
}

export { apply, inject, name };
