// Automation: a sidebar list of herdr-automation entries (left sidebar block,
// props { part: "list" }) and a detail dialog ({ automationId }) with config,
// Run now / Enable-Disable / Delete, and run history with live/saved logs.

import { View, div } from "gpui-kit";
import { h_flex, v_flex, InputState, Input, TextareaState, Textarea, ScrollHandle } from "gpui-base";
import {
  checking,
  closeOverlay,
  exec,
  home,
  knownAgents,
  nextCommand,
  notify,
  openOverlay,
  props,
  readTextFile,
  run,
  settings,
  theme,
  window,
} from "herdr";

const CLI = () => `${home()}/.local/bin/herdr-automation`;

const STATUS_LABEL = {
  running: "Running",
  completed: "Completed",
  failed: "Failed",
  timeout: "Timed out",
  cancelled: "Cancelled",
  skipped_missed: "Skipped (missed)",
  error: "Error",
};

async function cli(args, options = {}) {
  let r;
  try {
    r = await exec(CLI(), [...args, "--json"], options);
  } catch (e) {
    throw new Error(String(e?.message ?? e));
  }
  if (r.code !== 0) {
    const msg = (r.stderr || r.stdout || `herdr-automation failed (${r.code})`).trim().split("\n")[0];
    throw new Error(msg);
  }
  try {
    return JSON.parse(r.stdout || "{}");
  } catch (e) {
    throw new Error(`bad JSON from herdr-automation: ${String(e?.message ?? e)}`);
  }
}

const errText = (e) => String(e?.message ?? e ?? "unknown error");
const clip = (s, n = 180) => (s.length > n ? s.slice(0, n - 1) + "…" : s);

function statusColor(t, status) {
  if (status === "completed") return t.done;
  if (status === "running") return t.working;
  if (status === "failed" || status === "timeout" || status === "error") return t.blocked;
  if (status === "cancelled") return t.muted;
  return t.dim;
}

function fmtTime(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString([], {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

function fmtFull(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString([], { dateStyle: "medium", timeStyle: "short", hour12: false });
}

function fmtDuration(ms) {
  if (typeof ms !== "number" || !Number.isFinite(ms)) return null;
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`;
  const m = Math.floor(ms / 60000);
  const s = Math.round((ms % 60000) / 1000);
  return `${m}m ${s}s`;
}

function fmtNext(iso) {
  if (!iso) return "";
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return "";
  const diff = ms - Date.now();
  const abs = Math.abs(diff);
  if (abs < 60000) return diff >= 0 ? "in <1m" : "<1m ago";
  if (abs < 3600000) {
    const n = Math.round(abs / 60000);
    return diff >= 0 ? `in ${n}m` : `${n}m ago`;
  }
  if (abs < 86400000) {
    const n = Math.round(abs / 3600000);
    return diff >= 0 ? `in ${n}h` : `${n}h ago`;
  }
  return fmtTime(iso);
}

function formatCommand(cmd) {
  if (!Array.isArray(cmd)) return "—";
  return cmd.map((p) => (/\s/.test(p) ? JSON.stringify(p) : p)).join(" ");
}

const PI_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
const CODEX_LEVEL_ORDER = ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"];

function agentKind(value) {
  const v = String(value || "");
  if (v === "pi" || /(^|\/)pi$/.test(v)) return "pi";
  if (v === "codex" || /(^|\/)codex$/.test(v)) return "codex";
  if (v === "opencode" || /(^|\/)opencode$/.test(v)) return "opencode";
  return "other";
}

function isPiAgent(value) {
  return agentKind(value) === "pi";
}

function buildCommandTemplate(e) {
  const agent = e.agent || "pi";
  const kind = agentKind(agent);
  const parts = kind === "pi" ? ["pi"] : kind === "codex" ? ["codex", "exec"] : kind === "opencode" ? ["opencode", "run"] : [agent];
  if (kind === "pi") {
    if (e.provider) parts.push("--provider", e.provider);
    if (e.model) parts.push("--model", e.model);
    if (e.thinking) parts.push("--thinking", e.thinking);
    parts.push("-p", "{prompt}");
  } else if (kind === "codex") {
    if (e.model) parts.push("--model", e.model);
    if (e.thinking) parts.push("-c", `model_reasoning_effort=${e.thinking}`);
    parts.push("{prompt}");
  } else if (kind === "opencode") {
    if (e.model) parts.push("--model", e.provider ? `${e.provider}/${e.model}` : e.model);
    parts.push("{prompt}");
  } else {
    if (e.model) parts.push("--model", e.provider ? `${e.provider}/${e.model}` : e.model);
    parts.push("{prompt}");
  }
  return formatCommand(parts);
}

function formatAgentSummary(e) {
  const agent = e.agent || "pi";
  const parts = [agent];
  if (e.provider) parts.push(e.provider);
  if (e.model) parts.push(e.model);
  if (e.thinking) parts.push(`thinking ${e.thinking}`);
  return parts.join(" · ");
}

function scheduleToInput(schedule) {
  if (!schedule || typeof schedule !== "object") return "";
  if (schedule.type === "cron") return schedule.expr ?? "";
  if (schedule.type === "interval") {
    const m = Number(schedule.minutes ?? 60);
    if (m >= 60 && m % 60 === 0) return `0 */${m / 60} * * *`;
    if (m === 60) return "0 * * * *";
    if (m <= 59) return `*/${m} * * * *`;
    return "*/30 * * * *";
  }
  if (schedule.type === "days") {
    const [hh, mm] = String(schedule.time ?? "09:00").split(":");
    const dows = (schedule.days ?? []).map((d) => d % 7);
    return `${parseInt(mm ?? "0", 10)} ${parseInt(hh ?? "9", 10)} * * ${dows.join(",")}`;
  }
  return "";
}

function isPiLike(value) {
  return isPiAgent(value);
}

function mergePiModelMeta(storeText, configText) {
  const meta = {};
  const add = (prov, m) => {
    if (!prov || !m || !m.id) return;
    (meta[prov] ??= {})[m.id] = m;
  };
  try {
    const store = storeText ? JSON.parse(storeText) : null;
    if (store && typeof store === "object") {
      for (const [prov, entry] of Object.entries(store)) {
        if (entry && Array.isArray(entry.models)) {
          for (const m of entry.models) add(prov, m);
        }
      }
    }
  } catch {}
  try {
    const cfg = configText ? JSON.parse(configText) : null;
    const providers = cfg?.providers;
    if (providers && typeof providers === "object") {
      for (const [prov, entry] of Object.entries(providers)) {
        if (entry && Array.isArray(entry.models)) {
          for (const m of entry.models) add(prov, m);
        }
      }
    }
  } catch {}
  return meta;
}

function piLevelsFromMeta(modelMeta, thinkingColumn) {
  if (modelMeta) {
    if (modelMeta.reasoning === false) return ["off"];
    const map = modelMeta.thinkingLevelMap || {};
    return PI_LEVELS.filter((level) => {
      const mapped = map[level];
      if (mapped === null) return false;
      if (level === "xhigh" || level === "max") return mapped !== undefined;
      return true;
    });
  }
  return thinkingColumn ? [...PI_LEVELS] : ["off"];
}

function sortCodexLevels(levels) {
  const set = new Set(levels);
  return CODEX_LEVEL_ORDER.filter((l) => set.has(l));
}

export default class Automation extends View {
  init(_props, cx) {
    const p = props() ?? {};
    this.p = p;
    this.id = p.automationId ?? null;
    this.formNew = p.form === "new";
    this.mode = this.formNew ? "create" : this.id ? "detail" : "list";
    this.closed = false;
    this.mono = settings().font_family ?? "JetBrains Mono";
    this.editing = false;
    this.formError = "";
    this.formBusy = false;
    this.sections = { basics: true, prompt: true, agent: true, limits: true };
    this.openDropdown = null;
    this.promptHeight = 96;
    this.promptDrag = null;
    this.catalog = null;
    this.catalogLoading = false;
    this.agent = "pi";
    this.provider = "";
    this.model = "";
    this.thinking = "";
    this.errors = { schedule: "", cwd: "" };
    this.checkingField = { schedule: false, cwd: false };

    // list state
    this.items = null;
    this.error = "";
    this.listLoading = false;
    this.listRefreshPending = false;

    // detail state
    this.show = null;
    this.entry = null;
    this.runs = null;
    this.detailLoading = false;
    this.busy = null;
    this.confirmingDelete = false;
    this.actionError = "";
    this.actionNote = "";
    this.runOpening = null;
    this.runActionError = null;
    this.expanded = new Set();
    this.logs = {};
    this.logPending = {};

    if (this.mode !== "list") this.initForm({});

    if (checking()) return;
    if (this.mode !== "list") this.loadCatalog(cx);

    if (this.mode === "list") {
      this.loadList(cx);
      cx.timer.every(15000, (cx) => {
        if (this.closed) return;
        if (window()?.visible) this.loadList(cx);
      });
      cx.spawn(async (cx) => {
        for (;;) {
          const c = await nextCommand();
          if (this.closed) return;
          if (c === "refresh" || c === "automation.refresh") {
            if (this.listLoading) this.listRefreshPending = true;
            else this.loadList(cx);
          }
        }
      });
    } else if (this.mode === "detail") {
      this.loadDetail(cx);
      cx.timer.every(5000, (cx) => {
        if (this.closed) return;
        if (window()?.visible) this.loadDetail(cx);
      });
    }
  }

  close() {
    this.closed = true;
  }

  closeView() {
    const ov = props().overlay;
    if (ov) closeOverlay(ov);
    else run("pane.close");
  }

  // ------------------------------------------------------------ form

  initForm(values) {
    this.f = {
      name: InputState.new({ placeholder: "Automation name", value: values.name ?? "" }),
      schedule: InputState.new({
        placeholder: "*/30 * * * *",
        value: values.schedule ?? "",
      }),
      prompt: TextareaState.new({
        placeholder: "What should the agent do?",
        value: values.prompt ?? "",
        rows: 4,
      }),
      cwd: InputState.new({ placeholder: home(), value: values.cwd ?? home() }),
      timeout: InputState.new({ placeholder: "1800", value: values.timeout ?? "1800" }),
      grace: InputState.new({ placeholder: "600", value: values.grace ?? "600" }),
    };
    this.agent = values.agent ?? "pi";
    this.provider = values.provider ?? "";
    this.model = values.model ?? "";
    this.thinking = values.thinking ?? "";
    this.ddSearch = "";
    this.ddSearchState = InputState.new({ placeholder: "Search…" });
    this.ddSearchState.on("change", (_e, cx) => {
      this.ddSearch = this.ddSearchState.value();
      cx.notify();
    });
    this.ddScroll = ScrollHandle.new();
    this.f.schedule.on("change", (_e, cx) => {
      if (this.errors.schedule) {
        this.errors.schedule = "";
        cx.notify();
      }
    });
    this.f.schedule.on("blur", (_e, cx) => this.validateSchedule(cx));
    this.f.cwd.on("change", (_e, cx) => {
      if (this.errors.cwd) {
        this.errors.cwd = "";
        cx.notify();
      }
    });
    this.f.cwd.on("blur", (_e, cx) => this.validateCwd(cx));
  }

  validateSchedule(cx) {
    const value = String(this.f.schedule.value() ?? "").trim();
    this.checkingField.schedule = true;
    cx.spawn(async (cx) => {
      let err = "";
      try {
        await cli(["check-schedule", value]);
      } catch (e) {
        err = errText(e);
      }
      if (this.closed) return;
      if (String(this.f.schedule.value() ?? "").trim() !== value) {
        this.checkingField.schedule = false;
        return;
      }
      this.errors.schedule = err;
      this.checkingField.schedule = false;
      cx.notify();
    });
  }

  validateCwd(cx) {
    const value = String(this.f.cwd.value() ?? "").trim();
    this.checkingField.cwd = true;
    cx.spawn(async (cx) => {
      let err = "";
      try {
        await cli(["check-path", value]);
      } catch (e) {
        err = errText(e);
      }
      if (this.closed) return;
      if (String(this.f.cwd.value() ?? "").trim() !== value) {
        this.checkingField.cwd = false;
        return;
      }
      this.errors.cwd = err;
      this.checkingField.cwd = false;
      cx.notify();
    });
  }

  closeDropdown(cx) {
    if (this.openDropdown !== null) {
      this.openDropdown = null;
      this.ddSearch = "";
      try {
        this.ddSearchState.set_value("");
        this.ddSearchState.blur();
      } catch {}
    }
    if (cx) cx.notify();
  }

  toggleDropdown(key, cx) {
    const opening = this.openDropdown !== key;
    if (!opening) {
      this.closeDropdown(cx);
      return;
    }
    this.openDropdown = key;
    this.ddSearch = "";
    try {
      this.ddSearchState.set_value("");
      this.ddScroll.scroll_to_item(0);
    } catch {}
    cx.notify();
    cx.timer.after(50, () => {
      try {
        this.ddSearchState.focus();
      } catch {}
    });
  }

  fillForm(e) {
    this.f.name.set_value(e.name ?? "");
    this.f.schedule.set_value(scheduleToInput(e.schedule));
    this.f.prompt.set_value(e.prompt ?? "");
    this.f.cwd.set_value(e.cwd ?? home());
    this.agent = e.agent ?? "pi";
    this.provider = e.provider ?? "";
    this.model = e.model ?? "";
    this.thinking = e.thinking ?? "";
    this.f.timeout.set_value(String(e.timeoutSeconds ?? 1800));
    this.f.grace.set_value(String(e.missedGraceSeconds ?? 600));
    this.openDropdown = null;
    this.ddSearch = "";
    this.errors = { schedule: "", cwd: "" };
    this.checkingField = { schedule: false, cwd: false };
    try {
      this.ddSearchState.set_value("");
      this.ddSearchState.blur();
    } catch {}
  }

  startEdit(cx) {
    if (!this.entry) return;
    this.fillForm(this.entry);
    this.editing = true;
    this.formError = "";
    this.actionError = "";
    if (!this.catalog) this.loadCatalog(cx);
    cx.notify();
    try {
      this.f.name.focus();
    } catch {}
  }

  cancelEdit(cx) {
    this.editing = false;
    this.formError = "";
    this.closeDropdown();
    cx.notify();
  }

  loadCatalog(cx) {
    if (this.catalog) return;
    this.catalog = { agents: [], agentsLoading: true, byAgent: {} };
    cx.spawn(async (cx) => {
      const agents = [];
      try {
        const list = await knownAgents();
        const seen = new Set();
        for (const a of list ?? []) {
          if (!a || a.installed === false) continue;
          const value = a.key || a.run?.[0] || a.name;
          if (!value || seen.has(value)) continue;
          seen.add(value);
          const label = a.name && a.name !== value ? `${a.name} (${value})` : value;
          agents.push({ value, label });
        }
      } catch {}
      if (!agents.some((a) => agentKind(a.value) === "pi")) agents.unshift({ value: "pi", label: "pi" });
      if (this.closed) return;
      this.catalog.agents = agents;
      this.catalog.agentsLoading = false;
      cx.notify();
    });
    for (const kind of ["pi", "codex", "opencode"]) this.loadModelsFor(kind, cx);
  }

  loadModelsFor(kind, cx) {
    if (!this.catalog || kind === "other" || this.catalog.byAgent[kind]) return;
    this.catalog.byAgent[kind] = { loading: true, providers: [], models: {}, allLevels: [], error: "" };
    cx.spawn(async (cx) => {
      const data = { loading: false, providers: [], models: {}, allLevels: [], error: "" };
      try {
        if (kind === "pi") {
          const r = await exec(
            "/bin/zsh",
            ["-lc", 'source "$HOME/.zshrc" >/dev/null 2>&1 || true; exec "$@"', "zsh", "pi", "--list-models"],
            { timeout: 20000 },
          );
          if (r.code !== 0) {
            throw new Error((r.stderr || r.stdout || "pi --list-models failed").trim().split("\n")[0]);
          }
          let storeText = null;
          let configText = null;
          try {
            storeText = await readTextFile(`${home()}/.pi/agent/models-store.json`);
          } catch {}
          try {
            configText = await readTextFile(`${home()}/.pi/agent/models.json`);
          } catch {}
          const meta = mergePiModelMeta(storeText, configText);
          const models = {};
          for (const line of (r.stdout || "").split("\n")) {
            const t = line.trim().split(/\s+/);
            if (t.length < 6 || t[0] === "provider") continue;
            const prov = t[0];
            const mod = t[1];
            const thinkingCol = t[4] === "yes";
            const levels = piLevelsFromMeta(meta[prov]?.[mod], thinkingCol);
            (models[prov] ??= []).push({ value: mod, label: mod, levels });
          }
          data.models = models;
          data.providers = Object.keys(models).sort();
        } else if (kind === "codex") {
          const raw = await readTextFile(`${home()}/.codex/models_cache.json`);
          if (!raw) throw new Error("~/.codex/models_cache.json not found");
          const cache = JSON.parse(raw);
          const models = [];
          const levels = new Set();
          for (const m of cache.models ?? []) {
            if (!m?.slug) continue;
            if (m.visibility === "hide") continue;
            if (m.supported_in_api === false) continue;
            const lv = [
              ...new Set((m.supported_reasoning_levels ?? []).map((x) => x?.effort).filter(Boolean)),
            ];
            lv.forEach((l) => levels.add(l));
            models.push({ value: m.slug, label: m.slug, levels: sortCodexLevels(lv) });
          }
          if (!models.length) throw new Error("no codex models in cache");
          data.models = { "": models };
          data.providers = [];
          data.allLevels = sortCodexLevels([...levels]);
        } else if (kind === "opencode") {
          const r = await exec(
            "/bin/zsh",
            ["-lc", 'source "$HOME/.zshrc" >/dev/null 2>&1 || true; exec "$@"', "zsh", "opencode", "models"],
            { timeout: 20000 },
          );
          if (r.code !== 0) {
            throw new Error((r.stderr || r.stdout || "opencode models failed").trim().split("\n")[0]);
          }
          const models = {};
          const seen = new Set();
          for (const rawLine of (r.stdout || "").split("\n")) {
            const line = rawLine.trim();
            const idx = line.indexOf("/");
            if (idx <= 0 || idx === line.length - 1) continue;
            const prov = line.slice(0, idx);
            const mod = line.slice(idx + 1);
            const key = `${prov}/${mod}`;
            if (seen.has(key)) continue;
            seen.add(key);
            (models[prov] ??= []).push({ value: mod, label: mod, levels: [] });
          }
          if (!Object.keys(models).length) throw new Error("opencode models returned nothing");
          data.models = models;
          data.providers = Object.keys(models).sort();
        }
      } catch (e) {
        data.error = errText(e);
      }
      if (this.closed) return;
      data.loading = false;
      this.catalog.byAgent[kind] = data;
      this.clampThinking();
      cx.notify();
    });
  }

  dataForAgent() {
    return this.catalog?.byAgent?.[agentKind(this.agent)] ?? null;
  }

  thinkingValuesForCurrent() {
    const kind = agentKind(this.agent);
    const data = this.dataForAgent();
    if (kind === "pi") {
      if (!this.model) return [...PI_LEVELS];
      const lists = Object.values(data?.models ?? {});
      const m =
        (data?.models?.[this.provider || ""] ?? []).find((x) => x.value === this.model) ??
        lists.flat().find((x) => x.value === this.model);
      if (m && Array.isArray(m.levels)) return m.levels;
      return [...PI_LEVELS];
    }
    if (kind === "codex") {
      const m = (data?.models?.[""] ?? []).find((x) => x.value === this.model);
      if (m && Array.isArray(m.levels) && m.levels.length) return m.levels;
      if (data?.allLevels?.length) return data.allLevels;
      return CODEX_LEVEL_ORDER;
    }
    return [];
  }

  clampThinking() {
    const kind = agentKind(this.agent);
    if (kind === "opencode" || kind === "other") {
      this.thinking = "";
      return;
    }
    if (!this.thinking) return;
    const allowed = this.thinkingValuesForCurrent();
    if (!allowed.includes(this.thinking)) this.thinking = "";
  }

  agentOptions() {
    const opts = this.catalog?.agents?.length ? [...this.catalog.agents] : [];
    if (this.agent && !opts.some((o) => o.value === this.agent)) {
      opts.unshift({ value: this.agent, label: this.agent });
    }
    return opts.length ? opts : [{ value: "pi", label: "pi" }];
  }

  providerOptions() {
    const kind = agentKind(this.agent);
    if (kind === "codex") return [{ value: "", label: "OpenAI (built-in)" }];
    if (kind === "other") return [{ value: "", label: "(not applicable)" }];
    const data = this.dataForAgent();
    const emptyLabel =
      kind === "pi" ? "(pi default provider)" : "(opencode default provider)";
    const opts = [{ value: "", label: emptyLabel }];
    for (const p of data?.providers ?? []) {
      if (!opts.some((o) => o.value === p)) opts.push({ value: p, label: p });
    }
    if (this.provider && !opts.some((o) => o.value === this.provider)) {
      opts.push({ value: this.provider, label: this.provider });
    }
    return opts;
  }

  modelOptions() {
    const kind = agentKind(this.agent);
    const data = this.dataForAgent();
    if (kind === "codex") {
      const opts = [{ value: "", label: "(codex config default)" }];
      const list = data?.models?.[""] ?? [];
      for (const m of list) opts.push({ value: m.value, label: m.label });
      if (!list.length) {
        opts[0].label = data?.loading ? "(loading codex models…)" : "(codex models unavailable)";
      }
      if (this.model && !opts.some((o) => o.value === this.model)) {
        opts.push({ value: this.model, label: this.model });
      }
      return opts;
    }
    if (kind === "other") return [{ value: "", label: "(not available for this agent)" }];
    const emptyLabel = kind === "pi" ? "(pi default model)" : "(opencode default model)";
    if (!this.provider) {
      const opts = [{ value: "", label: emptyLabel }];
      if (this.model) opts.push({ value: this.model, label: this.model });
      return opts;
    }
    const opts = [];
    const list = data?.models?.[this.provider] ?? [];
    for (const m of list) opts.push({ value: m.value, label: m.label });
    if (this.model && !opts.some((o) => o.value === this.model)) {
      opts.push({ value: this.model, label: this.model });
    }
    if (!opts.length) {
      opts.push({
        value: "",
        label: data?.loading ? "(loading models…)" : `(no models for ${this.provider})`,
      });
    }
    return opts;
  }

  thinkingOptions() {
    const kind = agentKind(this.agent);
    if (kind === "pi") {
      const opts = [{ value: "", label: "(pi default thinking)" }];
      for (const level of this.thinkingValuesForCurrent()) {
        opts.push({ value: level, label: level });
      }
      if (this.thinking && !opts.some((o) => o.value === this.thinking)) {
        opts.push({ value: this.thinking, label: this.thinking });
      }
      return opts;
    }
    if (kind === "codex") {
      const opts = [{ value: "", label: "(codex default effort)" }];
      for (const level of this.thinkingValuesForCurrent()) {
        opts.push({ value: level, label: level });
      }
      if (this.thinking && !opts.some((o) => o.value === this.thinking)) {
        opts.push({ value: this.thinking, label: this.thinking });
      }
      return opts;
    }
    if (kind === "opencode") return [{ value: "", label: "(not exposed by opencode)" }];
    return [{ value: "", label: "(not configurable)" }];
  }

  pickOption(key, value, cx) {
    const kind = agentKind(this.agent);
    if (key === "agent") {
      const changed = value !== this.agent;
      this.agent = value;
      const newKind = agentKind(value);
      if (changed) {
        this.provider = "";
        this.model = "";
        this.thinking = "";
      }
      if (this.catalog && newKind !== "other" && !this.catalog.byAgent?.[newKind]) {
        this.loadModelsFor(newKind, cx);
      }
    } else if (key === "provider") {
      this.provider = kind === "codex" || kind === "other" ? "" : value;
      if (kind === "pi" || kind === "opencode") {
        if (value) {
          const list = this.dataForAgent()?.models?.[value] ?? [];
          if (!list.some((m) => m.value === this.model)) this.model = list[0]?.value ?? "";
        } else {
          this.model = "";
        }
      }
      this.clampThinking();
    } else if (key === "model") {
      this.model = value;
      this.clampThinking();
    } else if (key === "thinking") {
      this.thinking = value;
    }
    this.openDropdown = null;
    this.ddSearch = "";
    try {
      this.ddSearchState.set_value("");
      this.ddSearchState.blur();
    } catch {}
    cx.notify();
  }

  collectFormArgs() {
    const val = (state) => String(state?.value() ?? "").trim();
    const name = val(this.f.name);
    const schedule = val(this.f.schedule);
    const prompt = String(this.f.prompt.value() ?? "").trim();
    const cwd = val(this.f.cwd);
    const timeout = val(this.f.timeout) || "1800";
    const grace = val(this.f.grace) || "600";
    if (!name) throw new Error("Name is required");
    if (!schedule) throw new Error("Schedule is required: 5-field cron, e.g. */30 * * * * or 0 9 * * 1-5");
    if (!prompt) throw new Error("Prompt is required");
    return [
      "--name", name,
      "--schedule", schedule,
      "--prompt", prompt,
      "--cwd", cwd,
      "--agent", this.agent || "pi",
      "--provider", this.provider || "",
      "--model", this.model || "",
      "--thinking", this.thinking || "",
      "--timeout", timeout,
      "--grace", grace,
    ];
  }

  submitForm(cx, isEdit) {
    if (this.formBusy) return;
    this.formBusy = true;
    this.formError = "";
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const scheduleVal = String(this.f.schedule.value() ?? "").trim();
        const cwdVal = String(this.f.cwd.value() ?? "").trim();
        let scheduleErr = "";
        let cwdErr = "";
        try {
          await cli(["check-schedule", scheduleVal]);
        } catch (e) {
          scheduleErr = errText(e);
        }
        try {
          await cli(["check-path", cwdVal]);
        } catch (e) {
          cwdErr = errText(e);
        }
        if (this.closed) return;
        this.errors = { schedule: scheduleErr, cwd: cwdErr };
        if (scheduleErr || cwdErr) return;
        let args;
        try {
          args = this.collectFormArgs();
        } catch (e) {
          this.formError = errText(e);
          return;
        }
        const cmdArgs = isEdit ? ["edit", this.id, ...args] : ["create", ...args];
        await cli(cmdArgs);
        if (this.closed) return;
        run("automation.refresh");
        if (isEdit) {
          this.editing = false;
          this.actionNote = "Saved";
          this.actionError = "";
          this.loadDetail(cx);
        } else {
          this.closeView();
        }
      } catch (e) {
        if (!this.closed) this.formError = errText(e);
      } finally {
        this.formBusy = false;
        if (!this.closed) cx.notify();
      }
    });
  }

  formField(t, label, state, hint, error) {
    return v_flex()
      .flex_none()
      .gap(4)
      .child(div().text_size(11.5).font_medium().text_color(error ? t.blocked : t.muted).child(label))
      .child(
        Input.new(state)
          .w_full()
          .h(32)
          .px(10)
          .gap(6)
          .items_center()
          .rounded(7)
          .border_1()
          .border_color(error ? t.blocked : t.input)
          .bg(t.background)
          .text_size(12.5),
      )
      .when(Boolean(error), (el) =>
        el.child(
          div()
            .text_size(10.5)
            .line_height("15px")
            .text_color(t.blocked)
            .whitespace_normal()
            .child(error),
        ),
      )
      .when(!error && Boolean(hint), (el) =>
        el.child(div().text_size(10.5).line_height("15px").text_color(t.dim).child(hint)),
      );
  }

  formTextarea(t, label, state) {
    return v_flex()
      .flex_none()
      .gap(4)
      .when(Boolean(label), (el) =>
        el.child(div().text_size(11.5).font_medium().text_color(t.muted).child(label)),
      )
      .child(
        div()
          .relative()
          .w_full()
          .child(
            Textarea.new(state)
              .w_full()
              .h(this.promptHeight)
              .p(8)
              .rounded(7)
              .border_1()
              .border_color(t.input)
              .bg(t.background)
              .text_size(12.5),
          )
          .child(
            div()
              .id("automation-prompt-resize")
              .absolute()
              .right(3)
              .bottom(3)
              .size(16)
              .items_center()
              .justify_center()
              .cursor_nwse_resize()
              .on_mouse_down("left", (e, cx) => {
                cx.stop_propagation();
                this.promptDrag = { startY: e.position.y, startH: this.promptHeight };
                cx.notify();
              })
              .child(div().text_size(9).text_color(t.dim).child("◢")),
          ),
      )
      .child(div().text_size(10).text_color(t.dim).child("Drag the bottom-right corner to resize"));
  }

  filteredOptions(key, options) {
    const q = this.openDropdown === key ? String(this.ddSearch ?? "").trim().toLowerCase() : "";
    if (!q) return options;
    return options.filter(
      (o) => String(o.label ?? "").toLowerCase().includes(q) || String(o.value ?? "").toLowerCase().includes(q),
    );
  }

  dropdownField(t, label, key, value, options, hint) {
    const open = this.openDropdown === key;
    const current = options.find((o) => o.value === value) ?? {
      value,
      label: value || "Default",
    };
    const filtered = this.filteredOptions(key, options);
    const rowHeight = 29;
    const listHeight = Math.max(32, Math.min(170, filtered.length * rowHeight));
    return v_flex()
      .flex_1()
      .min_w(0)
      .gap(4)
      .child(div().text_size(11.5).font_medium().text_color(t.muted).child(label))
      .child(
        h_flex()
          .id(`automation-dd-${key}`)
          .w_full()
          .h(32)
          .px(10)
          .gap(6)
          .items_center()
          .rounded(7)
          .border_1()
          .border_color(open ? t.accent : t.input)
          .bg(t.background)
          .cursor_pointer()
          .hover((s) => s.border_color(t.muted))
          .on_click((_e, cx) => {
            cx.stop_propagation();
            this.toggleDropdown(key, cx);
          })
          .child(
            div()
              .flex_1()
              .min_w(0)
              .truncate()
              .text_size(12.5)
              .text_color(current.value ? t.foreground : t.dim)
              .child(current.label),
          )
          .child(div().text_size(10).text_color(t.dim).child(open ? "▴" : "▾")),
      )
      .when(open, (el) =>
        el.child(
          v_flex()
            .id(`automation-dd-panel-${key}`)
            .w_full()
            .flex_none()
            .rounded(7)
            .border_1()
            .border_color(t.border)
            .bg(t.popover)
            .overflow_hidden()
            .child(
              h_flex()
                .flex_none()
                .mx(6)
                .my(5)
                .h(26)
                .px(6)
                .gap(6)
                .items_center()
                .rounded(5)
                .border_1()
                .border_color(t.input)
                .bg(t.background)
                .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
                .child(Input.new(this.ddSearchState).flex_1().h_full().text_size(11.5)),
            )
            .child(
              v_flex()
                .id(`automation-dd-list-${key}`)
                .flex_none()
                .w_full()
                .h(listHeight)
                .min_h(0)
                .overflow_y_scrollbar()
                .mode("hover")
                .track_scroll(this.ddScroll)
                .children(
                  filtered.length === 0
                    ? [div().px(10).py(8).text_size(11.5).text_color(t.dim).child("No matches")]
                    : filtered.map((o) => {
                        const oid = `automation-dd-opt-${key}-${String(o.value || "default").replace(/[^a-zA-Z0-9_-]/g, "_")}`;
                        return h_flex()
                          .id(oid)
                          .h(rowHeight)
                          .flex_none()
                          .px(10)
                          .gap(6)
                          .items_center()
                          .text_size(12)
                          .cursor_pointer()
                          .hover((s) => s.bg(t.hover))
                          .tooltip(o.label)
                          .when(o.value === value, (row) => row.bg(t.selected))
                          .on_click((_e, cx) => {
                            cx.stop_propagation();
                            this.pickOption(key, o.value, cx);
                          })
                          .child(div().flex_1().min_w(0).truncate().child(o.label));
                      }),
                ),
            ),
        ),
      )
      .when(Boolean(hint), (el) =>
        el.child(
          div().text_size(10.5).line_height("15px").text_color(t.dim).whitespace_normal().child(hint),
        ),
      );
  }

  section(t, key, title, children) {
    const open = this.sections[key] !== false;
    return v_flex()
      .flex_none()
      .gap(8)
      .child(
        h_flex()
          .id(`automation-sec-${key}`)
          .flex_none()
          .h(28)
          .gap(6)
          .items_center()
          .rounded(5)
          .px(4)
          .cursor_pointer()
          .hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => {
            this.sections[key] = !open;
            this.closeDropdown();
            cx.notify();
          })
          .child(div().w(12).text_size(10).text_color(t.dim).child(open ? "▾" : "▸"))
          .child(div().text_size(11.5).font_medium().text_color(t.muted).child(title)),
      )
      .when(open, (el) => el.child(v_flex().flex_none().gap(9).children(children)));
  }

  renderForm(t, isEdit) {
    const submitLabel = this.formBusy ? "Saving…" : isEdit ? "Save" : "Create";
    const kind = agentKind(this.agent);
    const data = this.dataForAgent();
    const loading = !data || data.loading;
    const agentHint = this.catalog?.agentsLoading ? "Loading…" : "Installed agents";
    let providerHint = "Not applicable";
    let modelHint = "Model list unavailable";
    let thinkingHint = "Not available";
    if (kind === "pi" || kind === "opencode") {
      if (loading) providerHint = `Loading ${kind} providers…`;
      else if (data.error) providerHint = `Couldn't load: ${clip(data.error, 60)}`;
      else providerHint = kind === "pi" ? "Pi providers" : "OpenCode providers";
      if (!this.provider) modelHint = "Choose Provider first";
      else if (loading) modelHint = "Loading models…";
      else if (data.error) modelHint = "Models unavailable";
      else modelHint = `Models for ${this.provider}`;
      thinkingHint =
        kind === "pi"
          ? this.model
            ? "Levels for selected model"
            : "Select Model to filter levels"
          : "Not exposed by opencode";
    } else if (kind === "codex") {
      providerHint = "OpenAI (built-in)";
      if (loading) modelHint = "Loading codex models…";
      else if (data.error) modelHint = `Couldn't load: ${clip(data.error, 60)}`;
      else modelHint = this.model ? "Efforts for selected model" : "Codex models";
      thinkingHint = this.model ? "Efforts for selected model" : "Select Model to see efforts";
    } else {
      providerHint = "Not applicable";
      modelHint = "Model list unavailable";
      thinkingHint = "Not available";
    }
    return v_flex()
      .id("automation-form")
      .size_full()
      .min_h(0)
      .p(18)
      .gap(12)
      .bg(t.popover)
      .text_color(t.foreground)
      .text_size(13)
      .on_window_mouse_move((e, cx) => {
        if (!this.promptDrag) return;
        if (e.pressed_button !== "left") {
          this.promptDrag = null;
          return;
        }
        const z = settings().zoom || 1;
        const next = Math.max(
          72,
          Math.min(520, Math.round(this.promptDrag.startH + (e.position.y - this.promptDrag.startY) / z)),
        );
        if (next !== this.promptHeight) {
          this.promptHeight = next;
          cx.notify();
        }
      })
      .on_window_mouse_up("left", (_e, cx) => {
        if (this.promptDrag) {
          this.promptDrag = null;
          cx.notify();
        }
      })
      .child(
        h_flex()
          .flex_none()
          .gap(8)
          .items_center()
          .child(
            div()
              .flex_1()
              .min_w(0)
              .truncate()
              .text_size(15)
              .font_semibold()
              .child(isEdit ? "Edit automation" : "New automation"),
          )
          .child(
            this.actionButton(t, "automation-form-cancel", "Cancel", "secondary", (cx) => {
              if (isEdit) this.cancelEdit(cx);
              else this.closeView();
            }),
          )
          .child(
            this.actionButton(t, "automation-form-submit", submitLabel, "primary", (cx) => {
              this.submitForm(cx, isEdit);
            }, this.formBusy),
          ),
      )
      .when(Boolean(this.formError), (el) =>
        el.child(
          div()
            .flex_none()
            .p(8)
            .rounded(7)
            .bg(t.raised)
            .border_1()
            .border_color(t.blocked + "40")
            .text_size(11.5)
            .line_height("16px")
            .text_color(t.blocked)
            .whitespace_normal()
            .child(clip(this.formError, 300)),
        ),
      )
      .child(
        v_flex()
          .id("automation-form-body")
          .flex_1()
          .min_h(0)
          .overflow_y_scrollbar()
          .gap(10)
          .when(isEdit && Boolean(this.entry?.command), (el) =>
            el.child(
              div()
                .flex_none()
                .p(7)
                .rounded(6)
                .bg(t.raised)
                .text_size(11)
                .line_height("16px")
                .text_color(t.muted)
                .whitespace_normal()
                .child(
                  "This entry uses a custom command override. Saving these fields replaces it with the agent settings below.",
                ),
            ),
          )
          .child(
            this.section(t, "basics", "Basics", [
              this.formField(t, "Name", this.f.name),
              this.formField(
                t,
                "Schedule",
                this.f.schedule,
                "5-field cron: minute hour day-of-month month day-of-week — e.g. */30 * * * * or 0 9 * * 1-5",
                this.errors.schedule,
              ),
              this.formField(
                t,
                "Working folder",
                this.f.cwd,
                "Absolute path; defaults to home",
                this.errors.cwd,
              ),
            ]),
          )
          .child(this.section(t, "prompt", "Prompt", [this.formTextarea(t, "", this.f.prompt)]))
          .child(
            this.section(t, "agent", "Agent & model", [
              h_flex()
                .w_full()
                .flex_none()
                .items_start()
                .gap(8)
                .child(
                  this.dropdownField(
                    t,
                    "Agent",
                    "agent",
                    this.agent,
                    this.agentOptions(),
                    agentHint,
                  ),
                )
                .child(
                  this.dropdownField(
                    t,
                    "Provider",
                    "provider",
                    this.provider,
                    this.providerOptions(),
                    providerHint,
                  ),
                )
                .child(this.dropdownField(t, "Model", "model", this.model, this.modelOptions(), modelHint))
                .child(
                  this.dropdownField(
                    t,
                    "Thinking",
                    "thinking",
                    this.thinking,
                    this.thinkingOptions(),
                    thinkingHint,
                  ),
                ),
            ]),
          )
          .child(
            this.section(t, "limits", "Limits", [
              h_flex()
                .flex_none()
                .gap(10)
                .items_start()
                .child(div().flex_1().min_w(0).child(this.formField(t, "Timeout (s)", this.f.timeout)))
                .child(div().flex_1().min_w(0).child(this.formField(t, "Missed grace (s)", this.f.grace))),
            ]),
          ),
      );
  }

  // ------------------------------------------------------------ data

  loadList(cx) {
    if (this.closed || this.listLoading) return;
    this.listLoading = true;
    cx.spawn(async (cx) => {
      try {
        const data = await cli(["list"]);
        if (this.closed) return;
        this.items = Array.isArray(data.automations) ? data.automations : [];
        this.error = "";
      } catch (e) {
        if (this.closed) return;
        this.error = errText(e);
      } finally {
        this.listLoading = false;
      }
      if (this.closed) return;
      cx.notify();
      if (this.listRefreshPending) {
        this.listRefreshPending = false;
        this.loadList(cx);
      }
    });
  }

  loadDetail(cx) {
    if (this.closed || this.detailLoading) return;
    this.detailLoading = true;
    cx.spawn(async (cx) => {
      let refreshLogs = [];
      try {
        const show = await cli(["show", this.id]);
        const runs = await cli(["runs", this.id, "--limit", "50"]);
        if (this.closed) return;
        this.show = show;
        this.entry = show.automation;
        this.runs = Array.isArray(runs.runs) ? runs.runs : [];
        this.error = "";
        refreshLogs = this.runs.filter((r) => this.expanded.has(r.runId) && r.status === "running");
      } catch (e) {
        if (!this.closed) this.error = errText(e);
      } finally {
        this.detailLoading = false;
      }
      if (this.closed) return;
      for (const r of refreshLogs) this.loadLog(r, cx, true);
      cx.notify();
    });
  }

  loadLog(run, cx, quiet) {
    const rid = run.runId;
    if (this.logPending[rid]) return;
    this.logPending[rid] = true;
    if (!quiet) {
      this.logs[rid] = { ...(this.logs[rid] ?? {}), loading: true };
      cx.notify();
    }
    cx.spawn(async (cx) => {
      try {
        const data = await cli(["log", this.id, rid, "--tail", "200"]);
        if (this.closed) return;
        this.logs[rid] = {
          text: data.text ?? "",
          source: data.source ?? "saved",
          truncated: Boolean(data.truncated),
          loading: false,
        };
      } catch (e) {
        if (this.closed) return;
        this.logs[rid] = { ...(this.logs[rid] ?? {}), error: errText(e), loading: false };
      } finally {
        this.logPending[rid] = false;
      }
      if (!this.closed) cx.notify();
    });
  }

  runNow(cx) {
    if (this.busy) return;
    this.busy = "run";
    this.actionError = "";
    this.actionNote = "";
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const res = await cli(["run", this.id]);
        if (this.closed) return;
        this.actionNote = `Run started (${String(res.runId ?? "").slice(0, 8)}…)`;
        run("automation.refresh");
        this.loadDetail(cx);
      } catch (e) {
        if (!this.closed) this.actionError = errText(e);
      } finally {
        this.busy = null;
      }
      if (!this.closed) cx.notify();
    });
  }

  toggleEnabled(cx) {
    if (this.busy || !this.entry) return;
    const enable = !this.entry.enabled;
    this.busy = "toggle";
    this.actionError = "";
    this.actionNote = "";
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await cli([enable ? "enable" : "disable", this.id]);
        if (this.closed) return;
        this.actionNote = enable ? "Enabled" : "Disabled";
        run("automation.refresh");
        this.loadDetail(cx);
      } catch (e) {
        if (!this.closed) this.actionError = errText(e);
      } finally {
        this.busy = null;
      }
      if (!this.closed) cx.notify();
    });
  }

  deleteEntry(cx) {
    if (!this.confirmingDelete || this.busy || this.runOpening) return;
    this.busy = "delete";
    this.actionError = "";
    cx.notify();
    cx.spawn(async (cx) => {
      let result;
      try {
        result = await cli(["remove", this.id], { timeout: 600000 });
      } catch (e) {
        this.actionError = errText(e);
      } finally {
        this.busy = null;
      }
      if (!result) {
        if (!this.closed) cx.notify();
        return;
      }
      run("automation.refresh");
      if (result.warnings?.length) {
        notify({
          title: "Automation deleted with cleanup warnings",
          body: result.warnings.join("\n"),
          level: "warning",
        });
      }
      if (!this.closed) this.closeView();
    });
  }

  openSession(run, cx) {
    if (this.runOpening || this.confirmingDelete) return;
    if (!run.terminal || run.status === "skipped_missed") {
      this.runActionError = { runId: run.runId, text: "No terminal session for this run" };
      cx.notify();
      return;
    }
    this.runOpening = run.runId;
    this.runActionError = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await cli(["open-session", this.id, run.runId]);
        if (this.closed) return;
        this.runOpening = null;
        const ov = props().overlay;
        if (ov) closeOverlay(ov);
        else cx.notify();
      } catch (e) {
        if (this.closed) return;
        this.runOpening = null;
        this.runActionError = { runId: run.runId, text: errText(e) };
        cx.notify();
      }
    });
  }

  toggleRun(run, cx) {
    const rid = run.runId;
    if (this.expanded.has(rid)) {
      this.expanded.delete(rid);
      cx.notify();
      return;
    }
    this.expanded.add(rid);
    const existing = this.logs[rid];
    if (run.status !== "skipped_missed" && (!existing || existing.error)) this.loadLog(run, cx, false);
    cx.notify();
  }

  openDetail(id) {
    openOverlay({
      mod: "automation",
      kind: "dialog",
      width: 0.55,
      height: 0.75,
      props: { automationId: id },
    });
  }

  openCreate() {
    openOverlay({
      mod: "automation",
      kind: "dialog",
      width: 0.6,
      height: 0.8,
      props: { form: "new" },
    });
  }

  // ------------------------------------------------------------ pieces

  badge(t, label, color) {
    return div()
      .flex_none()
      .px(6)
      .py(2)
      .rounded(5)
      .bg(t.raised)
      .text_size(10.5)
      .font_medium()
      .text_color(color)
      .child(label);
  }

  sectionTitle(t, label) {
    return div().text_size(11.5).font_medium().text_color(t.dim).child(label);
  }

  actionButton(t, id, label, kind, onClick, disabledOverride) {
    const disabled = disabledOverride ?? Boolean(this.busy);
    const primary = kind === "primary";
    const danger = kind === "danger";
    return h_flex()
      .id(id)
      .h(30)
      .flex_none()
      .px(12)
      .items_center()
      .rounded(7)
      .border_1()
      .border_color(primary ? t.solid : danger ? t.blocked : t.input)
      .bg(primary ? t.solid : t.raised)
      .text_color(primary ? t.solid_foreground : danger ? t.blocked : t.foreground)
      .text_size(12)
      .font_medium()
      .cursor_pointer()
      .hover((s) => s.opacity(0.88))
      .when(disabled, (el) => el.opacity(0.5))
      .when(!disabled, (el) => el.on_click((_e, cx) => onClick(cx)))
      .child(label);
  }

  deleteConfirmation(t, entry) {
    return v_flex()
      .gap(7)
      .child(div().whitespace_normal().child(
        `Delete “${entry.name}”? The schedule, run history, and saved logs will be permanently deleted. Associated run terminals will be removed.`,
      ))
      .child(
        h_flex()
          .gap(8)
          .child(this.actionButton(t, "automation-delete-cancel", "Cancel", "secondary", (cx) => {
            this.confirmingDelete = false;
            this.actionError = "";
            cx.notify();
          }))
          .child(this.actionButton(
            t,
            "automation-delete-confirm",
            this.busy === "delete" ? "Deleting…" : "Delete automation",
            "danger",
            (cx) => this.deleteEntry(cx),
          )),
      );
  }

  field(t, label, value, options = {}) {
    return h_flex()
      .flex_none()
      .items_start()
      .gap(8)
      .child(div().w(104).flex_none().text_size(11.5).text_color(t.dim).child(label))
      .child(
        div()
          .flex_1()
          .min_w(0)
          .text_size(options.small ? 11.5 : 12.5)
          .line_height("18px")
          .text_color(options.small ? t.muted : t.foreground)
          .when(Boolean(options.mono), (el) => el.font_family(this.mono))
          .whitespace_normal()
          .child(value ?? "—"),
      );
  }

  // ------------------------------------------------------------ list

  heading(t) {
    const count = this.items?.length ?? 0;
    return h_flex()
      .h(30)
      .flex_none()
      .px(8)
      .mx(8)
      .mt(6)
      .items_center()
      .justify_between()
      .text_size(11.5)
      .font_medium()
      .text_color(t.dim)
      .child(
        h_flex()
          .gap(6)
          .items_center()
          .child("Automation")
          .when(count > 0, (el) => el.child(div().text_color(t.dim).opacity(0.8).child(String(count)))),
      )
      .child(
        h_flex()
          .gap(2)
          .items_center()
          .child(
            div()
              .id("automation-new")
              .px(6)
              .py(2)
              .rounded(5)
              .text_size(12)
              .text_color(t.dim)
              .cursor_pointer()
              .hover((s) => s.bg(t.hover).text_color(t.foreground))
              .tooltip("New automation")
              .on_click(() => this.openCreate())
              .child("+"),
          )
          .child(
            div()
              .id("automation-refresh")
              .px(6)
              .py(2)
              .rounded(5)
              .text_size(11)
              .text_color(t.dim)
              .cursor_pointer()
              .hover((s) => s.bg(t.hover).text_color(t.foreground))
              .tooltip("Refresh")
              .on_click((_e, cx) => this.loadList(cx))
              .child(this.listLoading ? "…" : "Refresh"),
          ),
      );
  }

  listRow(t, item) {
    const last = item.lastRun;
    return v_flex()
      .id(`automation-row-${item.id}`)
      .flex_none()
      .px(8)
      .py(6)
      .gap(3)
      .rounded(7)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .on_click(() => this.openDetail(item.id))
      .child(
        h_flex()
          .gap(7)
          .items_center()
          .child(div().flex_none().size(6).rounded_full().bg(item.enabled ? t.done : t.dim))
          .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(t.foreground).child(item.name ?? "Untitled"))
          .when(Boolean(last), (el) =>
            el.child(
              div()
                .flex_none()
                .text_size(10.5)
                .text_color(statusColor(t, last.status))
                .child(STATUS_LABEL[last.status] ?? last.status),
            ),
          ),
      )
      .child(
        h_flex()
          .pl(13)
          .gap(6)
          .items_center()
          .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.muted).child(item.scheduleText ?? "—"))
          .when(item.enabled && Boolean(item.nextRunAt), (el) =>
            el.child(div().flex_none().text_size(10.5).text_color(t.dim).child(`next ${fmtNext(item.nextRunAt)}`)),
          )
          .when(!item.enabled, (el) => el.child(div().flex_none().text_size(10.5).text_color(t.dim).child("paused"))),
      );
  }

  renderList(t) {
    const items = this.items;
    return v_flex()
      .size_full()
      .min_h(0)
      .text_size(13)
      .child(this.heading(t))
      .when(Boolean(this.error), (el) =>
        el.child(
          div()
            .px(16)
            .py(4)
            .text_size(11.5)
            .line_height("16px")
            .text_color(t.blocked)
            .whitespace_normal()
            .child(clip(this.error)),
        ),
      )
      .when(items === null && !this.error, (el) =>
        el.child(div().px(16).py(6).text_size(12).text_color(t.dim).child("Loading…")),
      )
      .when(items !== null && items.length === 0, (el) =>
        el.child(
          v_flex()
            .px(16)
            .py(6)
            .gap(5)
            .child(div().text_size(12).text_color(t.dim).child("No automations yet."))
            .child(
              div()
                .text_size(10.5)
                .line_height("15px")
                .text_color(t.dim)
                .whitespace_normal()
                .child("Click + to add one, or run herdr-automation create --name … --schedule interval:60 --prompt …"),
            ),
        ),
      )
      .when(items !== null && items.length > 0, (el) =>
        el.child(
          v_flex()
            .id("automation-list")
            .flex_1()
            .min_h(0)
            .px(8)
            .overflow_y_scrollbar()
            .mode("hover")
            .children(items.map((item) => this.listRow(t, item))),
        ),
      );
  }

  // ------------------------------------------------------------ detail

  logBox(t, run) {
    if (run.status === "skipped_missed") return div();
    const lg = this.logs[run.runId];
    if (!lg || (lg.loading && !lg.text && !lg.error)) {
      return div().px(10).pb(8).text_size(11.5).text_color(t.dim).child("Loading log…");
    }
    const parts = [];
    if (lg.error) {
      parts.push(div().text_size(11.5).text_color(t.blocked).whitespace_normal().child(clip(lg.error)));
    }
    if (lg.text) {
      const text = lg.text.length > 20000 ? lg.text.slice(-20000) : lg.text;
      parts.push(
        h_flex()
          .gap(6)
          .items_center()
          .text_size(10.5)
          .text_color(t.dim)
          .child(
            `${lg.source === "live" ? "live output" : "saved log"}${lg.truncated ? " · truncated" : ""}`,
          ),
      );
      const lines = text.split("\n");
      parts.push(
        v_flex()
          .gap(0)
          .children(lines.map((line) => div().min_w(0).whitespace_normal().child(line === "" ? " " : line))),
      );
    } else if (!lg.error) {
      parts.push(div().text_size(11.5).text_color(t.dim).child("No log output."));
    }
    return v_flex()
      .id(`automation-log-${run.runId}`)
      .mx(8)
      .mb(8)
      .mt(2)
      .p(8)
      .gap(4)
      .max_h(260)
      .min_h(0)
      .overflow_y_scrollbar()
      .rounded(6)
      .bg(t.background)
      .border_1()
      .border_color(t.border)
      .font_family(this.mono)
      .text_size(11)
      .line_height("15px")
      .text_color(t.foreground)
      .children(parts);
  }

  runRow(t, run) {
    const expanded = this.expanded.has(run.runId);
    const color = statusColor(t, run.status);
    const meta = [];
    if (run.trigger) meta.push(run.trigger);
    if (run.startedAt) meta.push(fmtTime(run.startedAt));
    else if (run.endedAt) meta.push(fmtTime(run.endedAt));
    const dur = fmtDuration(run.durationMs);
    if (dur) meta.push(dur);
    if (run.exitCode !== null && run.exitCode !== undefined) meta.push(`exit ${run.exitCode}`);
    const errorColor =
      run.status === "failed" || run.status === "timeout" || run.status === "error" ? t.blocked : t.muted;
    return v_flex()
      .flex_none()
      .rounded(8)
      .when(expanded, (el) => el.bg(t.raised).border_1().border_color(t.border))
      .child(
        h_flex()
          .id(`automation-run-${run.runId}`)
          .px(8)
          .py(6)
          .gap(8)
          .items_center()
          .rounded(7)
          .cursor_pointer()
          .hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => this.toggleRun(run, cx))
          .child(div().flex_none().text_size(11).font_medium().text_color(color).child(STATUS_LABEL[run.status] ?? run.status))
          .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.muted).child(meta.join(" · ")))
          .child(
            h_flex()
              .id(`automation-run-open-${run.runId}`)
              .h(22)
              .px(8)
              .flex_none()
              .items_center()
              .rounded(5)
              .border_1()
              .border_color(t.input)
              .bg(t.raised)
              .text_size(10.5)
              .text_color(t.foreground)
              .when(!run.terminal || run.status === "skipped_missed" || this.confirmingDelete, (el) => el.opacity(0.4))
              .when(Boolean(run.terminal) && run.status !== "skipped_missed" && !this.confirmingDelete, (el) =>
                el
                  .cursor_pointer()
                  .hover((s) => s.bg(t.hover))
                  .on_click((_e, ectx) => {
                    ectx.stop_propagation();
                    this.openSession(run, ectx);
                  }),
              )
              .child(this.runOpening === run.runId ? "Opening…" : "Open session"),
          )
          .child(div().flex_none().text_size(11).text_color(t.dim).child(expanded ? "Hide" : "Details")),
      )
      .when(Boolean(run.error), (el) =>
        el.child(
          div()
            .px(10)
            .pb(5)
            .text_size(11.5)
            .line_height("16px")
            .text_color(errorColor)
            .whitespace_normal()
            .child(run.error),
        ),
      )
      .when(Boolean(this.runActionError) && this.runActionError.runId === run.runId, (el) =>
        el.child(
          div()
            .px(10)
            .pb(5)
            .text_size(11.5)
            .line_height("16px")
            .text_color(t.blocked)
            .whitespace_normal()
            .child(this.runActionError.text),
        ),
      )
      .when(expanded, (el) => el.child(this.logBox(t, run)));
  }

  renderDetail(t) {
    const e = this.entry;
    const header = h_flex()
      .flex_none()
      .gap(8)
      .items_center()
      .child(
        div()
          .flex_1()
          .min_w(0)
          .truncate()
          .text_size(15)
          .font_semibold()
          .text_color(t.foreground)
          .child(e?.name ?? "Automation"),
      )
      .when(Boolean(e), (el) =>
        el.child(this.badge(t, e.enabled ? "enabled" : "disabled", e.enabled ? t.done : t.dim)),
      )
      .child(
        h_flex()
          .id("automation-close")
          .h(28)
          .px(10)
          .flex_none()
          .items_center()
          .rounded(7)
          .border_1()
          .border_color(t.input)
          .bg(t.raised)
          .text_size(12)
          .text_color(t.muted)
          .cursor_pointer()
          .hover((s) => s.bg(t.hover).text_color(t.foreground))
          .when(this.busy === "delete", (el) => el.opacity(0.5))
          .when(this.busy !== "delete", (el) => el.on_click(() => this.closeView()))
          .child("Close"),
      );

    const body = v_flex().id("automation-detail-body").flex_1().min_h(0).overflow_y_scrollbar().gap(10);

    if (this.error) {
      body.child(
        div()
          .flex_none()
          .p(8)
          .rounded(7)
          .bg(t.raised)
          .border_1()
          .border_color(t.blocked + "40")
          .text_size(11.5)
          .line_height("16px")
          .text_color(t.blocked)
          .whitespace_normal()
          .child(clip(this.error, 300)),
      );
    }

    if (!e) {
      body.child(
        div().text_size(12).text_color(t.dim).child(this.error ? "Couldn't load this automation." : "Loading…"),
      );
    } else {
      body.child(
        v_flex()
          .flex_none()
          .gap(6)
          .child(this.sectionTitle(t, "Configuration"))
          .child(this.field(t, "Schedule", this.show?.scheduleText ?? "—"))
          .child(
            this.field(
              t,
              "Next run",
              e.enabled ? fmtFull(this.show?.nextRunAt) : `${fmtFull(this.show?.nextRunAt)} (paused)`,
            ),
          )
          .child(this.field(t, "Working folder", e.cwd ?? "—", { mono: true, small: true }))
          .child(this.field(t, "Agent", formatAgentSummary(e), { small: true }))
          .child(
            this.field(
              t,
              "Command",
              e.command ? `${formatCommand(e.command)} (custom override)` : buildCommandTemplate(e),
              { mono: true, small: true },
            ),
          )
          .child(
            this.field(
              t,
              "Limits",
              `timeout ${e.timeoutSeconds}s · missed grace ${e.missedGraceSeconds}s`,
            ),
          )
          .child(this.field(t, "Prompt", e.prompt ?? "—"))
          .child(this.field(t, "ID", e.id ?? "—", { mono: true, small: true })),
      );

      body.child(
        v_flex()
          .flex_none()
          .gap(7)
          .child(this.confirmingDelete ? this.deleteConfirmation(t, e) :
            h_flex()
              .gap(8)
              .items_center()
              .child(
                this.actionButton(t, "automation-run-now", this.busy === "run" ? "Starting…" : "Run now", "primary", (cx) =>
                  this.runNow(cx),
                ),
              )
              .child(
                this.actionButton(t, "automation-edit", "Edit", "secondary", (cx) => this.startEdit(cx)),
              )
              .child(
                this.actionButton(
                  t,
                  "automation-toggle",
                  this.busy === "toggle" ? "Updating…" : e.enabled ? "Disable" : "Enable",
                  "secondary",
                  (cx) => this.toggleEnabled(cx),
                ),
              )
              .child(
                this.actionButton(t, "automation-delete", "Delete…", "danger", (cx) => {
                  this.confirmingDelete = true;
                  this.actionNote = "";
                  this.actionError = "";
                  cx.notify();
                }, Boolean(this.busy || this.runOpening)),
              )
              .when(Boolean(this.actionNote), (el) =>
                el.child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.dim).child(this.actionNote)),
              ),
          )
          .when(Boolean(this.actionError), (el) =>
            el.child(
              div()
                .text_size(11.5)
                .line_height("16px")
                .text_color(t.blocked)
                .whitespace_normal()
                .child(clip(this.actionError)),
            ),
          ),
      );

      const runs = this.runs;
      body.child(
        v_flex()
          .flex_none()
          .gap(5)
          .child(this.sectionTitle(t, runs === null ? "Runs" : `Runs (${runs.length})`))
          .when(runs === null, (el) => el.child(div().text_size(12).text_color(t.dim).child("Loading runs…")))
          .when(Array.isArray(runs) && runs.length === 0, (el) =>
            el.child(div().text_size(12).text_color(t.dim).child("No runs yet.")),
          )
          .when(Array.isArray(runs) && runs.length > 0, (el) =>
            el.child(v_flex().gap(4).children(runs.map((r) => this.runRow(t, r)))),
          ),
      );
    }

    return v_flex()
      .id("automation-detail")
      .size_full()
      .min_h(0)
      .p(18)
      .gap(12)
      .bg(t.popover)
      .text_color(t.foreground)
      .text_size(13)
      .child(header)
      .child(body);
  }

  render() {
    const t = theme();
    if (this.mode === "create") return this.renderForm(t, false);
    if (this.mode === "detail") {
      if (this.editing) return this.renderForm(t, true);
      return this.renderDetail(t);
    }
    return this.renderList(t);
  }
}
