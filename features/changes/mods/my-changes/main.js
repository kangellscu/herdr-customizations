// SPDX-License-Identifier: Apache-2.0
// Based on Herdr App v0.1.21. Modified for the Git Graph view and selectable diff styles.
// See LICENSE and NOTICE.

import { View, div, PathBuilder, Background } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, Scrollbar, v_virtual_list, v_resizable, resizable_panel } from "gpui-base";
import { spaces, panes, focused, exec, readTextFile, watchFolder, theme, settings, window, props } from "herdr";

// The panels share data in one VM, but their host tasks belong to separate copies.
const scans = globalThis[Symbol.for("herdr.repoStatus.v2")] ??= new Map();

async function repoStatus(root, on, { after, visiting, urgent, allowInactive }, cx, current) {
  const repo = JSON.stringify([on, root]), now = Date.now();
  for (const [key, scan] of scans) {
    if (scan.pollAt <= now || (!scan.pollAt && scan.task.is_done())) scans.delete(key);
  }
  while (current()) {
    let scan = scans.get(repo);
    const pending = scan && !scan.pollAt && !scan.task.is_done();
    const reusable = scan?.status?.code === 0 && Date.now() < scan.pollAt
      && (scan.started >= after || (!urgent && Date.now() < scan.watchAt));
    if (!reusable && (!pending || (visiting && scan.started !== undefined && scan.started < after))) {
      if (!allowInactive && window()?.active === false) return null;
      const next = {};
      next.task = cx.spawn(async cx => {
        await cx.sleep(25); // Let both listeners for a watch batch join before starting Git.
        if (!allowInactive && window()?.active === false) return;
        next.started = Date.now();
        try {
          next.status = await exec("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"], { cwd: root, on });
        } catch (error) {
          next.error = error;
        } finally {
          const finished = Date.now(), duration = finished - next.started;
          const delay = duration < 500 ? 0 : Math.min(60000, 5 * duration);
          next.watchAt = finished + delay;
          next.pollAt = finished + Math.max(10000, delay);
          if (next.status?.code !== 0 && scans.get(repo) === next) scans.delete(repo);
        }
      });
      scans.set(repo, next);
      scan = next;
    }
    // Resume through our own host task, so another copy's close cannot cancel our follow-up work.
    while (current() && !scan.pollAt && !scan.task.is_done()) await cx.sleep(50);
    if (!current()) return null;
    if (!scan.pollAt) continue; // The scanning copy closed or reloaded.
    return scan;
  }
  return null;
}

function location() {
  const space = spaces().find((s) => s.active), f = focused();
  const pane = f?.pane ? panes().find(p => p.pane === f.pane) : null;
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  return { cwd: pane?.cwd || f?.cwd || space?.folder, on };
}
const key = () => JSON.stringify(location());
// Reads write nothing under .git (no index refresh or lock, no fsmonitor cookie):
// the folder watch would see it, and every refresh would start the next one.
const READ = ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "diff.autoRefreshIndex=false"];
const countLines = (text) => text ? text.split("\n").length - Number(text.endsWith("\n")) : 0;
const wideGlyph = /[\p{Ideographic}\p{Emoji_Presentation}\p{Extended_Pictographic}\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\ufe10-\ufe19\ufe30-\ufe6f\uff01-\uff60\uffe0-\uffe6]/gu;

// Keep room for spacing marks and give wide glyphs at least two columns.
function displayColumns(text) {
  let columns = text.length;
  for (const glyph of text.match(wideGlyph) ?? []) {
    if (glyph.length === 1) columns++;
  }
  return columns;
}

// The diff was laid out for 11px text: 20px rows, 7px characters.
const rowHeight = size => Math.ceil(size * 1.8), charWidth = size => size * 0.64;

// Text draws a tab as nothing: pad each to the next 4-column stop.
const untab = (text) => text.replace(/[^\t]*\t/g, (s) => s.slice(0, -1).padEnd((s.length - 1) - (s.length - 1) % 4 + 4));

// A small syntax highlighter: comments, strings, numbers, keywords and calls.
const KEYWORDS = {
  js: new Set("import export from as default const let var function async await return if else for while do switch case break continue new class extends super this typeof instanceof in of try catch finally throw yield static get set void delete true false null undefined interface type enum implements readonly public private protected declare namespace abstract keyof infer satisfies".split(" ")),
  py: new Set("import from as def class return if elif else for while in not and or is None True False try except finally with lambda yield async await pass break continue raise global nonlocal assert del".split(" ")),
  go: new Set("import package func var const type struct interface map chan go defer return if else for range switch case default break continue fallthrough goto select nil true false".split(" ")),
  rs: new Set("use mod fn let mut const static struct enum impl trait pub crate self super return if else match for while loop in break continue as where type unsafe async await move ref true false Some None Ok Err".split(" ")),
  sh: new Set("if then else elif fi for while do done case esac in function return export local unset source alias echo cd set exit".split(" ")),
  json: new Set(["true", "false", "null"]),
};
function languageFor(path) {
  const name = (path || "").split("/").pop() || "", dot = name.lastIndexOf(".");
  const ext = dot < 0 ? "" : name.slice(dot + 1).toLowerCase();
  if (["ts", "tsx", "js", "jsx", "mjs", "cjs", "mts", "cts"].includes(ext)) return "js";
  if (["py", "pyi"].includes(ext)) return "py";
  if (ext === "go") return "go";
  if (ext === "rs") return "rs";
  if (["sh", "bash", "zsh", "fish"].includes(ext)) return "sh";
  if (["json", "jsonc"].includes(ext)) return "json";
  return "";
}
function highlight(text, lang, t) {
  if (!lang) return [{ text, color: null }];
  const words = KEYWORDS[lang] || null, out = [], hashComments = lang === "py" || lang === "sh";
  const add = (s, color) => {
    if (!s) return;
    const last = out[out.length - 1];
    if (last && last.color === color) last.text += s; else out.push({ text: s, color });
  };
  let i = 0;
  while (i < text.length) {
    const rest = text.slice(i);
    let m;
    if (lang !== "json" && (m = (hashComments ? /^#.*/ : /^\/\/.*|^\/\*[\s\S]*?\*\//).exec(rest))) {
      add(m[0], t.dim); i += m[0].length; continue;
    }
    if ((m = /^(?:"""[\s\S]*?"""|\'\'\'[\s\S]*?\'\'\'|"(?:\\.|[^"\\])*"?|'(?:\\.|[^'\\])*'?|`(?:\\.|[^`\\])*`?)/.exec(rest))) {
      add(m[0], t.ansi2); i += m[0].length; continue;
    }
    if ((m = /^\b(?:0[xX][0-9a-fA-F_]+|\d[\d_]*(?:\.\d+)?(?:[eE][+-]?\d+)?)\b/.exec(rest))) {
      add(m[0], t.ansi3); i += m[0].length; continue;
    }
    if ((m = /^[A-Za-z_$][\w$]*/.exec(rest))) {
      const w = m[0];
      if (words && words.has(w)) add(w, t.ansi5);
      else if (/^\s*\(/.test(rest.slice(w.length))) add(w, t.ansi4);
      else add(w, null);
      i += w.length; continue;
    }
    add(rest[0], null); i++;
  }
  return out;
}

// Turns unified diff lines into side-by-side rows: context shares a row, old and
// new lines are paired up, and the leftovers get a blank cell on the other side.
function diffRows(lines) {
  const rows = [];
  let old = 0, next = 0, dels = [], adds = [];
  const flush = () => {
    const count = Math.max(dels.length, adds.length);
    for (let i = 0; i < count; i++) rows.push({ kind: "=", left: dels[i] ?? null, right: adds[i] ?? null });
    dels = []; adds = [];
  };
  for (const line of lines) {
    const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line);
    if (match) { flush(); old = +match[1]; next = +match[2]; rows.push({ kind: "@", text: line }); continue; }
    const kind = line[0];
    if (kind === "-") {
      if (adds.length) flush();
      dels.push({ kind: "-", number: old++, text: untab(line.slice(1)) || " " });
    } else if (kind === "+") {
      adds.push({ kind: "+", number: next++, text: untab(line.slice(1)) || " " });
    } else if (kind === " ") {
      flush();
      const text = untab(line.slice(1)) || " ";
      rows.push({ kind: "=", left: { kind: "", number: old++, text }, right: { kind: "", number: next++, text } });
    } else {
      flush();
      rows.push({ kind: "", text: line });
    }
  }
  flush();
  return rows;
}

function unifiedRows(lines) {
  let old = 0, next = 0;
  return lines.map((line) => {
    const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line);
    if (match) { old = +match[1]; next = +match[2]; return { kind: "@", text: line }; }
    const kind = line[0];
    if (kind === "-") return { kind, number: old++, text: untab(line.slice(1)) || " " };
    if (kind === "+") return { kind, number: next++, text: untab(line.slice(1)) || " " };
    if (kind === " ") { old++; return { kind, number: next++, text: untab(line.slice(1)) || " " }; }
    return { kind: "", text: line };
  });
}

const GRAPH_ROW = 36;
const GRAPH_PAGE = 200;
const LANE_COLORS = ["ansi4", "ansi2", "ansi3", "ansi5", "ansi6", "ansi1"];

function readPref(name) {
  try { return localStorage.getItem(name); } catch { return null; }
}
function writePref(name, value) {
  try { localStorage.setItem(name, value); } catch {}
}

function shortTime(seconds) {
  const age = Math.max(0, Math.floor(Date.now() / 1000) - (Number(seconds) || 0));
  if (age < 60) return "now";
  if (age < 3600) return `${Math.floor(age / 60)}m`;
  if (age < 86400) return `${Math.floor(age / 3600)}h`;
  const days = Math.floor(age / 86400);
  if (days < 14) return `${days}d`;
  if (days < 60) return `${Math.floor(days / 7)}w`;
  if (days < 730) return `${Math.floor(days / 30)}mo`;
  return `${Math.floor(days / 365)}y`;
}

function parseRefs(text) {
  const refs = [];
  for (const raw of (text || "").split(", ")) {
    let s = raw.trim();
    if (!s) continue;
    if (s.startsWith("tag: ")) s = s.slice(5).trim();
    let arrow = "";
    const at = s.indexOf(" -> ");
    if (at > 0) { arrow = s.slice(at + 4).trim(); s = s.slice(0, at).trim(); }
    if (s === "HEAD") {
      if (arrow) refs.push({ kind: "head", label: arrow.startsWith("refs/heads/") ? arrow.slice(11) : arrow });
      else refs.push({ kind: "head", label: "HEAD" });
      continue;
    }
    if (s.endsWith("/HEAD") && arrow) continue;
    if (s.startsWith("refs/heads/")) { refs.push({ kind: "branch", label: s.slice(11) }); continue; }
    if (s.startsWith("refs/remotes/")) { refs.push({ kind: "remote", label: s.slice(13) }); continue; }
    if (s.startsWith("refs/tags/")) { refs.push({ kind: "tag", label: s.slice(10) }); continue; }
    refs.push({ kind: "other", label: s.replace(/^refs\//, "") });
  }
  const rank = { head: 0, branch: 1, remote: 2, tag: 3, other: 4 };
  refs.sort((a, b) => (rank[a.kind] ?? 9) - (rank[b.kind] ?? 9));
  return refs;
}

// A branch labels three commits: the commit it opened from, each merge commit
// that brought it in, and its last commit. HEAD's commit is filled instead of outlined.
function decorateBranches(commits) {
  const byHash = new Map();
  for (const commit of commits) byHash.set(commit.hash, commit);
  let headCommit = null, headBranch = "HEAD";
  const branches = [];
  for (const commit of commits) {
    const keep = [];
    for (const ref of commit.refs) {
      if (ref.kind === "head") { headCommit = commit; headBranch = ref.label; }
      else if (ref.kind === "branch") branches.push({ name: ref.label, tip: commit.hash });
      else if (ref.kind === "tag") continue;
      else keep.push(ref);
    }
    commit.refs = keep;
  }
  if (headCommit) {
    headCommit.isHead = true;
    if (headBranch && headBranch !== "HEAD" && !branches.some((b) => b.name === headBranch)) {
      branches.push({ name: headBranch, tip: headCommit.hash });
    }
  }
  const addBranch = (commit, name, extra = {}) => {
    if (!commit) return null;
    let label = commit.refs.find((r) => r.kind === "branch" && r.label === name);
    if (!label) { label = { kind: "branch", label: name, ...extra }; commit.refs.push(label); }
    else Object.assign(label, extra);
    return label;
  };
  for (const branch of branches) if (branch.tip) addBranch(byHash.get(branch.tip), branch.name);
  const ancestorCache = new Map();
  const isAncestor = (a, b) => {
    if (!a || !b) return false;
    const key = `${a}>${b}`;
    if (ancestorCache.has(key)) return ancestorCache.get(key);
    let found = false;
    const stack = [b], seen = new Set();
    while (stack.length) {
      const hash = stack.pop();
      if (hash === a) { found = true; break; }
      if (seen.has(hash)) continue;
      seen.add(hash);
      const commit = byHash.get(hash);
      if (commit) for (const parent of commit.parents) if (!seen.has(parent)) stack.push(parent);
    }
    ancestorCache.set(key, found);
    return found;
  };
  const firstParentChain = (tip) => {
    const out = new Set();
    let commit = byHash.get(tip);
    while (commit && !out.has(commit.hash)) { out.add(commit.hash); commit = byHash.get(commit.parents[0]); }
    return out;
  };
  const chains = new Map(branches.map((b) => [b.name, firstParentChain(b.tip)]));
  const bases = new Map();
  for (const branch of branches) {
    if (branch.name !== headBranch && branches.some((o) => o !== branch && o.tip === branch.tip)) {
      bases.set(branch.name, branch.tip);
      continue;
    }
    const chainB = chains.get(branch.name);
    const lineage = new Set();
    for (const other of branches) {
      if (other === branch || other.tip === branch.tip) continue;
      const otherChain = chains.get(other.name);
      if (isAncestor(other.tip, branch.tip) && !chainB.has(other.tip)) continue;
      if (isAncestor(branch.tip, other.tip) && otherChain.has(branch.tip)) continue;
      for (const hash of otherChain) lineage.add(hash);
    }
    let commit = byHash.get(branch.tip);
    while (commit && !lineage.has(commit.hash)) commit = byHash.get(commit.parents[0]);
    bases.set(branch.name, commit && commit.hash !== branch.tip ? commit.hash : null);
  }
  const ownPaths = new Map();
  for (const branch of branches) {
    const own = new Set();
    const base = bases.get(branch.name);
    let commit = byHash.get(branch.tip);
    while (commit && commit.hash !== base && !own.has(commit.hash)) {
      own.add(commit.hash);
      commit = byHash.get(commit.parents[0]);
    }
    ownPaths.set(branch.name, own);
  }
  for (const branch of branches) {
    const base = bases.get(branch.name);
    if (!base) continue;
    const baseCommit = byHash.get(base);
    if (!baseCommit) continue;
    let owners = branches.filter((b) => b !== branch && ownPaths.get(b.name).has(base));
    if (!owners.length) owners = branches.filter((b) => b !== branch && chains.get(b.name).has(base));
    const owner = owners.find((b) => chains.get(b.name).has(base)) || owners[0] || null;
    if (owner) addBranch(baseCommit, owner.name, { base: true });
    else addBranch(baseCommit, branch.name, { base: true });
  }
  const mergeTargetName = (commit) => {
    const match = / into ([^\s]+)\s*$/i.exec(commit.subject || "");
    return match && match[1] ? match[1].replace(/[.,;:]$/, "") : null;
  };
  for (const commit of commits) {
    if (commit.parents.length < 2) continue;
    const owners = branches.filter((b) => ownPaths.get(b.name).has(commit.hash));
    const owner = owners[0] || null;
    if (owner) addBranch(commit, owner.name, { merge: true });
    else {
      const name = mergeTargetName(commit);
      if (name) addBranch(commit, name, { merge: true });
    }
  }
  if (headCommit) {
    const name = headBranch && headBranch !== "HEAD" ? headBranch : "HEAD";
    for (const commit of commits) for (const ref of commit.refs) if (ref.kind === "branch") ref.fill = false;
    addBranch(headCommit, name).fill = true;
  }
  const rank = (r) => r.fill ? 0 : r.kind === "branch" ? 1 : r.kind === "remote" ? 2 : r.kind === "tag" ? 3 : 4;
  for (const commit of commits) commit.refs.sort((a, b) => rank(a) - rank(b));
  return new Map(branches.map((b) => [b.name, b.tip]));
}

function parseCommits(stdout) {
  const commits = [];
  for (const record of (stdout || "").split("\x1e")) {
    const clean = record.replace(/^[\r\n]+/, "");
    if (!clean.trim()) continue;
    const parts = clean.split("\x1f");
    if (parts.length < 6) continue;
    const [hash, parents, refs, author, time, ...rest] = parts;
    commits.push({
      hash, parents: parents ? parents.split(" ").filter(Boolean) : [],
      refs: parseRefs(refs), author, time: Number(time) || 0,
      subject: rest.join("\x1f"),
    });
  }
  return commits;
}

function commitFileRows(nameStatus, numstat) {
  const stats = new Map();
  for (const entry of (numstat || "").split("\0")) {
    if (!entry) continue;
    const [a, d, ...rest] = entry.split("\t");
    if (!rest.length) continue;
    const path = rest.join("\t");
    stats.set(path, { add: Number(a) || 0, del: Number(d) || 0, binary: a === "-" });
  }
  const files = [];
  const fields = (nameStatus || "").split("\0");
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const code = fields[i], path = fields[i + 1];
    if (!path) continue;
    const ch = code[0];
    const status = ch === "A" ? "A" : ch === "D" ? "D" : "M";
    const stat = stats.get(path) || { add: 0, del: 0, binary: false };
    files.push({ path, status, ...stat });
  }
  return files;
}

function diffLinesFrom(stdout, file) {
  const all = (stdout || "").replace(/\n$/, "").split("\n");
  const first = all.findIndex((line) => line.startsWith("@@"));
  if (first < 0) return [file?.binary ? "Binary file changed" : "No text diff available"];
  return all.slice(first, first + 1500).map((line) => line.length > 4000 ? line.slice(0, 4000) + "… (line truncated)" : line);
}

function noCommitError(stderr) {
  return /does not have any commits yet|bad default revision|unknown revision|ambiguous argument 'HEAD'/i.test(stderr || "");
}

function layoutGraph(commits, { syntheticLane = null } = {}) {
  const lanes = [];
  const rows = [];
  const commitLanes = [];
  const MID = GRAPH_ROW / 2;
  let maxLanes = 0;
  for (const commit of commits) {
    const before = lanes.slice();
    const matches = [];
    for (let i = 0; i < before.length; i++) if (before[i] && before[i].hash === commit.hash) matches.push(i);
    let lane;
    if (commit.uncommitted && syntheticLane != null) {
      lane = syntheticLane;
      while (lanes.length <= lane) lanes.push(null);
    } else if (matches.length) lane = matches[0];
    else {
      lane = before.indexOf(null);
      if (lane < 0) { lane = before.length; lanes.push(null); }
    }
    const segs = [];
    for (let i = 0; i < before.length; i++) {
      const entry = before[i];
      if (!entry) continue;
      const dash = Boolean(entry.dash);
      if (entry.hash === commit.hash) {
        if (i === lane) segs.push({ k: "v", lane: i, y0: 0, y1: MID, c: i, dash });
        else {
          segs.push({ k: "elbow", lane: i, node: lane, v: "up", h: lane > i ? "right" : "left", c: i, dash });
          segs.push({ k: "h", node: lane, end: i, c: i, dash });
        }
      } else {
        segs.push({ k: "v", lane: i, y0: 0, y1: GRAPH_ROW, c: i, dash });
      }
    }
    const outDash = Boolean(commit.uncommitted);
    for (let k = 1; k < matches.length; k++) lanes[matches[k]] = null;
    if (commit.parents.length) {
      lanes[lane] = { hash: commit.parents[0], dash: outDash };
      segs.push({ k: "v", lane, y0: MID, y1: GRAPH_ROW, c: lane, dash: outDash });
      for (let p = 1; p < commit.parents.length; p++) {
        let j = lanes.indexOf(null);
        if (j < 0) { j = lanes.length; lanes.push(null); }
        lanes[j] = { hash: commit.parents[p], dash: false };
        segs.push({ k: "h", node: lane, end: j, c: j, dash: false });
        segs.push({ k: "elbow", lane: j, node: lane, v: "down", h: lane > j ? "right" : "left", c: j, dash: false });
      }
    } else {
      lanes[lane] = null;
    }
    segs.push({ k: "dot", lane, c: lane, synthetic: Boolean(commit.uncommitted) });
    commitLanes.push(lane);
    while (lanes.length && lanes[lanes.length - 1] == null) lanes.pop();
    maxLanes = Math.max(maxLanes, before.length, lanes.length, lane + 1);
    rows.push(segs);
  }
  return { rows, lanes: maxLanes, commitLanes };
}

export default class Changes extends View {
  init(_props, cx) {
    this.files = []; this.message = ""; this.handle = cx.focus_handle();
    const options = props();
    this.graphEnabled = options?.git_graph === true;
    this.sideBySide = options?.side_by_side_diff === true;
    this.hOffset = 0; this.hMaxOffset = 0; this.hViewWidth = 0; this.hTrackWidth = 0; this.hDrag = null;
    this.wheel = { axis: null, accX: 0, accY: 0, at: 0 };
    this.setLines([]);
    this.input = InputState.new({ placeholder: "Commit message" });
    this.input.on("change", (_e, cx) => {
      const hadMessage = Boolean(this.message.trim());
      this.message = this.input.value();
      if (hadMessage !== Boolean(this.message.trim())) cx.notify();
    });
    this.input.on("submit", (_e, cx) => this.commit(cx));
    this.input.on("focus", (_e, cx) => { this.typing = true; cx.notify(); });
    this.input.on("blur", (_e, cx) => { this.typing = false; cx.notify(); });
    this.tab = this.graphEnabled && readPref("my-changes.tab") === "graph" ? "graph" : "changes";
    this.scope = readPref("my-changes.graphScope") === "current" ? "current" : "all";
    this.graph = null; this.graphSeq = 0;
    this.commit = null; this.commitSeq = 0; this.commitDiffSeq = 0;
    this.refresh(cx);
    cx.timer.every(500, cx => this.refreshIfDue(cx));
  }

  refreshIfDue(cx) {
    const active = window()?.active !== false, context = this.context;
    const refocused = active && this.windowActive === false;
    this.windowActive = active;
    if (!context) return;
    if (refocused && (context.dirtyAt || !context.watch)) context.catchUp = true;
    if (!active || this.loading || this.busy) return;
    const now = Date.now();
    if (context.catchUp || (context.dirtyAt && now >= context.watchAt) || now >= context.pollAt) this.refresh(cx);
  }

  watch(root, context, cx) {
    if (context.on || context.watch?.root === root) return;
    context.watch?.pending?.cancel();
    const watch = { root };
    context.watch = watch;
    cx.spawn(async cx => {
      try {
        while (this.context === context && context.watch === watch) {
          watch.pending = watchFolder(root);
          const paths = await watch.pending;
          if (paths.length && context.watch === watch && this.current(context)) {
            context.dirtyAt = Date.now() + 1;
            this.refreshIfDue(cx);
          }
        }
      } catch {
        if (context.watch === watch) context.watch = null;
      }
    });
  }

  // One visit to a folder: results from an earlier visit to the same folder are stale too.
  current(context) {
    return this.context === context && key() === context.key;
  }

  refresh(cx, force = false) {
    const { cwd, on } = location(), next = key();
    const visiting = next !== this.context?.key;
    if (visiting) {
      this.context?.watch?.pending?.cancel();
      this.context = { key: next, on, dirtyAt: 0 }; this.root = null; this.files = []; this.open = null;
      this.setLines([]); this.message = ""; this.input.set_value(""); this.error = null; this.note = null; this.closed = false; this.limited = false;
      this.graph = null; this.graphSeq++;
      this.commit = null; this.commitSeq++; this.commitDiffSeq++;
      this.loading = false;
    }
    // A load left behind in another folder (a slow git, a read that never ends) must not hold this one.
    const context = this.context;
    const now = Date.now();
    if (!cwd) {
      context.catchUp = false;
      context.dirtyAt = 0;
      context.pollAt = now + 10000;
      return;
    }
    if (this.loading || this.busy) return;
    if (force || (context.catchUp && !context.dirtyAt)) context.dirtyAt = now + 1;
    const request = {
      after: visiting ? now + 1 : context.dirtyAt || (context.lastStatus ?? -1) + 1,
      visiting,
      urgent: force || visiting || context.catchUp,
      allowInactive: force || visiting,
    };
    context.catchUp = false;
    context.pollAt = context.watchAt = now + 10000;
    this.loading = true;
    cx.spawn(async (cx) => {
      try {
        const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on });
        if (!this.current(context)) return;
        if (top.code !== 0) {
          this.root = null; this.files = []; this.setLines([]); this.open = null; this.error = "Not a git repository";
          this.graph = null; this.graphSeq++;
          this.commit = null; this.commitSeq++; this.commitDiffSeq++;
          return;
        }
        const root = top.stdout.trim(), git = (args) => exec("git", [...READ, ...args], { cwd: root, on });
        this.watch(root, context, cx);
        const scan = await repoStatus(root, on, request, cx, () => this.context === context);
        if (!scan || !this.current(context)) return;
        const { status, started, pollAt, watchAt } = scan;
        context.lastStatus = started;
        context.pollAt = pollAt;
        context.watchAt = watchAt;
        // A failed scan still answers the edit that asked for it: retrying at once would spin.
        if (context.dirtyAt <= started) context.dirtyAt = 0;
        if (scan.error) throw scan.error;
        if (status.code !== 0) throw new Error(status.stderr);
        if (request.urgent && request.after > started) context.catchUp = true;
        const entries = status.stdout.split("\0").filter(Boolean), shown = entries.slice(0, 1000);
        const tracked = shown.some(entry => !entry.startsWith("??"));
        const hasHead = tracked && (await git(["rev-parse", "--verify", "HEAD"])).code === 0;
        const stats = {};
        const results = !tracked ? [] : hasHead ? [await git(["diff", "HEAD", "--numstat", "-z", "--no-renames"])] : [await git(["diff", "--cached", "--numstat", "-z", "--no-renames"]), await git(["diff", "--numstat", "-z", "--no-renames"])];
        for (const result of results) {
          if (result.code !== 0) throw new Error(result.stderr);
          for (const entry of result.stdout.split("\0")) {
            const [a, d, ...parts] = entry.split("\t");
            if (!parts.length) continue;
            const path = parts.join("\t"), old = stats[path] ?? { add: 0, del: 0 };
            stats[path] = { add: old.add + (Number(a) || 0), del: old.del + (Number(d) || 0), binary: a === "-" };
          }
        }
        const files = [];
        for (const entry of shown) {
          const xy = entry.slice(0, 2), path = entry.slice(3), fresh = xy === "??";
          const conflict = xy.includes("U") || xy === "AA" || xy === "DD";
          const s = conflict ? "U" : xy.includes("D") ? "D" : fresh || xy.includes("A") ? "A" : "M";
          const stat = stats[path] ?? { add: 0, del: 0 };
          files.push({ path, status: s, fresh, ...stat });
        }
        if (!this.current(context)) return;
        this.root = root; this.on = on; this.hasHead = hasHead; this.files = files; this.limited = entries.length > 1000; this.error = null;
        if (this.open && !files.some((f) => f.path === this.open)) { this.open = null; this.setLines([]); }
        // The first file's diff shows until you pick another.
        if (!this.open && !this.closed && files.length) this.open = files[0].path;
        if (this.open) {
          try { await this.load(this.open, context); }
          catch { if (this.current(context)) this.setLines(["Cannot preview this diff (too large or unreadable)"]); }
        }
      } catch (e) { if (this.current(context)) this.error = String(e); }
      finally {
        if (this.context === context) {
          this.loading = false;
          if (this.tab === "graph" && this.root) this.reloadGraph(cx);
        }
        cx.notify();
      }
    });
  }

  async load(path, context) {
    const file = this.files.find((f) => f.path === path), root = this.root, on = this.on;
    if (!file) return;
    let lines;
    if (file.fresh || (!this.hasHead && file.status === "A")) {
      const text = await readTextFile(`${root}/${path}`, { on }).catch(() => null);
      if (text === null) lines = ["Cannot preview this file (binary, too large, or unreadable)"];
      else if (text.includes("\0")) lines = ["Binary file · no text diff"];
      else {
        file.add = countLines(text);
        lines = [`@@ -0,0 +1,${file.add} @@`, ...text.slice(0, 400000).replace(/\n$/, "").split("\n").slice(0, 1500).map(l => `+${l}`)];
      }
    } else {
      const r = await exec("git", [...READ, "diff", ...(this.hasHead ? ["HEAD"] : []), "--no-ext-diff", "--no-textconv", "--no-color", "--", path], { cwd: root, on });
      if (r.code !== 0) throw new Error(r.stderr);
      const all = r.stdout.replace(/\n$/, "").split("\n"), first = all.findIndex((l) => l.startsWith("@@"));
      lines = first < 0 ? [file.binary ? "Binary file changed" : "No text diff available"] : all.slice(first);
    }
    if (this.current(context) && this.open === path) this.setLines(lines.slice(0, 1500).map(line => line.length > 4000 ? line.slice(0, 4000) + "… (line truncated)" : line));
  }

  setLines(lines) {
    const parsed = this.diffState(lines);
    this.rows = parsed.rows;
    this.oldGutterChars = parsed.oldChars;
    this.newGutterChars = parsed.newChars;
    this.unifiedWidth = parsed.unifiedWidth;
    this.splitWidth = parsed.splitWidth ?? 0;
    this.hOffset = 0; this.hDrag = null;
    this.wheel = { axis: null, accX: 0, accY: 0, at: 0 };
  }

  setHOffset(value, maxOffset, cx) {
    const next = Math.max(0, Math.min(maxOffset, value));
    if (Math.abs(next - this.hOffset) < 0.01) return;
    this.hOffset = next;
    if (cx) cx.notify();
  }

  handleDiffWheel(e, maxOffset, cx) {
    const w = this.wheel || (this.wheel = { axis: null, accX: 0, accY: 0, at: 0 });
    const now = Date.now();
    const dx = Number(e.delta?.x) || 0, dy = Number(e.delta?.y) || 0;
    if (e.touch_phase === "started" || now - w.at > 250) {
      w.axis = null; w.accX = 0; w.accY = 0;
    }
    w.at = now;
    if (maxOffset < 0.5) return;
    if (e.modifiers?.shift) {
      const shiftDx = Math.abs(dx) > 0.01 ? dx : dy;
      if (Math.abs(shiftDx) > 0.01) {
        w.axis = "x";
        this.setHOffset(this.hOffset + shiftDx, maxOffset, cx);
        cx.stop_propagation();
      }
      return;
    }
    if (!w.axis) {
      w.accX += dx; w.accY += dy;
      const ax = Math.abs(w.accX), ay = Math.abs(w.accY);
      const threshold = 6;
      if (ax < threshold && ay < threshold) return;
      if (ax > ay * 1.2) w.axis = "x";
      else w.axis = "y";
    }
    if (w.axis === "x") {
      if (Math.abs(dx) > 0.01) this.setHOffset(this.hOffset + dx, maxOffset, cx);
      cx.stop_propagation();
    }
  }

  setTab(tab, cx) {
    if (this.tab === tab) return;
    this.tab = tab;
    this.hOffset = 0; this.hDrag = null;
    this.wheel = { axis: null, accX: 0, accY: 0, at: 0 };
    writePref("my-changes.tab", tab);
    if (tab === "graph" && this.root && this.context) this.reloadGraph(cx, { force: true });
    cx.notify();
  }

  setScope(scope, cx) {
    if (this.scope === scope) return;
    this.scope = scope;
    writePref("my-changes.graphScope", scope);
    this.commit = null; this.commitSeq++; this.commitDiffSeq++;
    if (this.tab === "graph") this.reloadGraph(cx);
    cx.notify();
  }

  ensureGraph(cx) {
    if (this.tab !== "graph" || !this.root || !this.context) return;
    const g = this.graph;
    if (g && g.root === this.root && g.scope === this.scope) return;
    this.reloadGraph(cx, { quiet: true });
  }

  reloadGraph(cx, { limit, force = false, quiet = false } = {}) {
    if (!this.context || !this.root) return;
    const context = this.context, root = this.root, on = this.on, scope = this.scope;
    const same = this.graph && this.graph.root === root && this.graph.scope === scope;
    if (same && this.graph.loading && !force) return;
    const lim = limit ?? (same ? this.graph.limit : GRAPH_PAGE);
    const g = same ? this.graph : (this.graph = { root, scope, on, limit: lim, commits: [], rows: [], lanes: 0, laneW: 10, gutterW: 18, loading: true, error: null, hasMore: false });
    g.limit = lim; g.loading = true; g.error = null;
    const seq = ++this.graphSeq;
    if (!quiet) cx.notify();
    cx.spawn(async (cx) => {
      try {
        const args = [...READ, "log", `--max-count=${lim}`, "--date-order", "--decorate=full", ...(scope === "all" ? ["--all"] : ["--first-parent"]), "--pretty=format:%H%x1f%P%x1f%D%x1f%an%x1f%ct%x1f%s%x1e"];
        const r = await exec("git", args, { cwd: root, on });
        if (this.graph !== g || this.graphSeq !== seq || this.context !== context) return;
        if (r.code !== 0 && !noCommitError(r.stderr)) throw new Error((r.stderr || r.stdout).trim() || "git log failed");
        const raw = r.code === 0 ? r.stdout : "";
        const hasUncommitted = this.files.length > 0;
        const sig = `${raw}\x1d${hasUncommitted ? "1" : "0"}`;
        if (g.sig !== sig) {
          const commits = parseCommits(raw);
          if (this.commit && !commits.some((c) => c.hash === this.commit.hash)) {
            this.commit = null; this.commitSeq++; this.commitDiffSeq++;
          }
          const branchTips = decorateBranches(commits);
          if (scope === "current") {
            for (const commit of commits) if (commit.parents.length > 1) commit.parents = commit.parents.slice(0, 1);
          }
          let headIndex = commits.findIndex((c) => c.isHead);
          const headBranch = headIndex >= 0 ? commits[headIndex].refs.find((r) => r.kind === "branch" && r.fill)?.label : null;
          let allColorLanes = null;
          if (scope === "current") {
            const colorArgs = [...READ, "log", `--max-count=${lim}`, "--date-order", "--decorate=full", "--all", "--pretty=format:%H%x1f%P%x1f%D%x1f%an%x1f%ct%x1f%s%x1e"];
            const cr = await exec("git", colorArgs, { cwd: root, on }).catch(() => null);
            if (this.graph !== g || this.graphSeq !== seq || this.context !== context) return;
            if (cr && cr.code === 0) {
              const allCommits = parseCommits(cr.stdout);
              const allTips = decorateBranches(allCommits);
              const allLayout = layoutGraph(allCommits);
              const allIndex = new Map(allCommits.map((c, i) => [c.hash, i]));
              allColorLanes = new Map();
              for (const [name, tip] of allTips) {
                const i = allIndex.get(tip);
                if (i != null) allColorLanes.set(name, allLayout.commitLanes[i]);
              }
            }
          }
          const synthetic = hasUncommitted
            ? { hash: "__uncommitted__", parents: headIndex >= 0 ? [commits[headIndex].hash] : [], refs: [], uncommitted: true }
            : null;
          const offset = synthetic ? 1 : 0;
          let layout;
          if (synthetic && headIndex > 0) {
            const real = layoutGraph(commits);
            layout = layoutGraph([synthetic, ...commits], { syntheticLane: real.lanes });
          } else {
            layout = layoutGraph(synthetic ? [synthetic, ...commits] : commits);
          }
          const headColor = allColorLanes && headBranch ? allColorLanes.get(headBranch) : null;
          if (scope === "current" && headColor != null) {
            for (const row of layout.rows) for (const seg of row) if (!seg.dash) seg.c = headColor;
          }
          const laneW = layout.lanes <= 5 ? 24 : Math.max(12, Math.floor(120 / layout.lanes));
          g.raw = raw; g.sig = sig; g.offset = offset;
          g.commits = commits; g.rows = layout.rows; g.lanes = layout.lanes;
          g.commitLanes = layout.commitLanes;
          g.laneW = laneW; g.gutterW = Math.max(28, layout.lanes * laneW + 8);
          const tipIndex = new Map(commits.map((c, i) => [c.hash, i + offset]));
          const branchLanes = new Map();
          for (const [name, tip] of branchTips) {
            const globalLane = allColorLanes?.get(name);
            if (globalLane != null) branchLanes.set(name, globalLane);
            else {
              const i = tipIndex.get(tip);
              if (i != null) branchLanes.set(name, layout.commitLanes[i]);
            }
          }
          for (const commit of commits) {
            for (const ref of commit.refs) if (ref.kind === "branch") ref.colorLane = branchLanes.get(ref.label);
          }
          g.headLane = headIndex >= 0 ? layout.commitLanes[headIndex + offset] ?? 0 : (offset ? layout.commitLanes[0] ?? 0 : 0);
        }
        g.hasMore = g.commits.length >= lim;
        g.loading = false; g.error = null;
      } catch (e) {
        if (this.graph === g && this.graphSeq === seq && this.context === context) {
          g.loading = false;
          g.error = String(e);
        }
      }
      cx.notify();
    });
  }

  loadMoreGraph(cx) {
    const g = this.graph;
    if (!g || g.loading || !g.hasMore) return;
    this.reloadGraph(cx, { limit: g.limit + GRAPH_PAGE });
  }

  pick(path, cx) {
    this.open = this.open === path ? null : path; this.setLines([]); this.note = null;
    this.closed = !this.open;
    const context = this.context;
    if (this.open) cx.spawn(async (cx) => {
      try { await this.load(path, context); }
      catch (e) { if (this.current(context) && this.open === path) this.note = `Cannot preview this diff (too large or unreadable): ${e}`; }
      cx.notify();
    });
    cx.notify();
  }

  commit(cx) {
    if (!this.message.trim() || !this.root || this.busy || this.loading || this.context?.key !== key()) return;
    const root = this.root, on = this.on, context = this.context, message = this.message.trim();
    this.busy = true; this.note = null;
    cx.spawn(async (cx) => {
      try {
        for (const args of [["add", "-A"], ["commit", "-m", message]]) {
          const r = await exec("git", args, { cwd: root, on });
          if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim());
        }
        if (this.current(context)) { this.message = ""; this.input.set_value(""); }
      } catch (e) { if (this.current(context)) this.note = `Commit failed: ${e}`; }
      finally { this.busy = false; this.refresh(cx, true); cx.notify(); }
    });
    cx.notify();
  }

  gutter(size, chars) { return Math.ceil(chars * charWidth(size)) + 4; }

  diffCell(cell, chars, t, size, lang, offset = 0) {
    const bg = cell?.kind === "-" ? t.ansi1 + "30" : cell?.kind === "+" ? t.ansi2 + "28" : null;
    const marker = cell?.kind === "-" ? "−" : cell?.kind === "+" ? "+" : " ";
    const code = cell ? highlight(cell.text, lang, t) : [];
    const codeContent = h_flex().flex_none().items_center().when(offset > 0, (e) => e.ml(-offset))
      .children(code.map((tok) => div().flex_none().whitespace_nowrap()
        .when(Boolean(tok.color), (e) => e.text_color(tok.color)).child(tok.text.replace(/ /g, "\u00a0"))));
    const codeClip = h_flex().flex_1().min_w(0).h_full().items_center().justify_start().overflow_hidden().child(codeContent);
    return h_flex().flex_1().min_w(0).h_full().items_center().when(Boolean(bg), (e) => e.bg(bg))
      .child(div().w(this.gutter(size, chars)).flex_none().text_right().pr(4).text_color(t.dim).child(cell ? String(cell.number) : ""))
      .child(div().w(Math.ceil(charWidth(size) * 1.5)).flex_none().text_center()
        .text_color(cell?.kind === "-" ? t.ansi1 : cell?.kind === "+" ? t.ansi2 : t.dim).child(cell ? marker : ""))
      .child(codeClip);
  }

  diffRow(row, t, size, lang, leftChars = this.oldGutterChars, rightChars = this.newGutterChars, offset = 0) {
    const height = rowHeight(size);
    if (row.kind === "@") return div().w_full().px(12).h(height).flex_none().truncate().bg(t.raised).text_color(t.dim).child(row.text);
    if (row.kind === "") return div().w_full().px(12).h(height).flex_none().truncate().text_color(t.dim).child(row.text);
    return h_flex().w_full().h(height).flex_none().items_center()
      .child(this.diffCell(row.left, leftChars, t, size, lang, offset))
      .child(div().w(1).h_full().flex_none().bg(t.border))
      .child(this.diffCell(row.right, rightChars, t, size, lang, offset));
  }

  unifiedDiffRow({ kind, number, text }, t, size, chars) {
    const height = rowHeight(size);
    if (kind === "@") return div().w_full().px(12).h(height).flex_none().truncate().bg(t.raised).text_color(t.dim).child(text);
    return h_flex().w_full().h(height).flex_none().gap(10)
      .when(kind === "+", (el) => el.bg(t.ansi2 + "18"))
      .when(kind === "-", (el) => el.bg(t.ansi1 + "18"))
      .child(div().w(this.gutter(size, chars)).flex_none().text_right().text_color(t.dim)
        .child(number === undefined ? "" : String(number)))
      .child(div().flex_1().min_w(0).truncate().child(text));
  }

  sideBySideMetrics(size, leftChars, rightChars, splitWidth, viewportWidth) {
    const half = Math.max(0, (viewportWidth - 1) / 2);
    const gutter = Math.max(this.gutter(size, leftChars), this.gutter(size, rightChars));
    const marker = Math.ceil(charWidth(size) * 1.5);
    const codeView = Math.max(0, half - gutter - marker);
    const content = Math.max(1, splitWidth) * charWidth(size) + 12;
    return { codeView, content, maxOffset: Math.max(0, content - codeView) };
  }

  sideBySideScrollbar(id, t, offset, maxOffset, metrics) {
    const trackWidth = Math.max(0, (this.hViewWidth || 0) - 12);
    if (maxOffset < 0.5 || trackWidth < 1) return div().absolute().left(0).right(0).bottom(0).h(10);
    const total = Math.max(metrics.content, metrics.codeView);
    const ratio = total > 0 ? Math.max(0.05, Math.min(1, metrics.codeView / total)) : 1;
    const thumbWidth = Math.max(24, Math.min(trackWidth, Math.round(trackWidth * ratio)));
    const travel = Math.max(0, trackWidth - thumbWidth);
    const thumbLeft = travel > 0 ? Math.round((offset / maxOffset) * travel) : 0;
    const dragging = Boolean(this.hDrag);
    return h_flex().absolute().left(0).right(0).bottom(0).h(10).px(6).items_center()
      .child(div().id(id + "-hscroll-track").flex_1().h(6).relative().rounded(3).bg(t.border).cursor_pointer()
        .on_mouse_down("left", (e, cx) => {
          const x = e.local_position?.x ?? 0;
          if (travel > 0) this.setHOffset(((Math.max(0, Math.min(travel, x - thumbWidth / 2)) / travel) * maxOffset), maxOffset, cx);
          cx.stop_propagation();
        })
        .child(div().absolute().left(thumbLeft).top(0).w(thumbWidth).h(6).rounded(3)
          .bg(dragging ? t.accent : t.dim).cursor_grab()
          .when(dragging, (e) => e.cursor_grabbing())
          .hover((s) => s.bg(t.accent))
          .on_mouse_down("left", (e, cx) => {
            this.hDrag = {
              startX: e.position.x,
              startOffset: offset,
              maxOffset,
              travel,
            };
            cx.stop_propagation();
            cx.notify();
          })));
  }

  diffList(id, rows, t, size, lang, leftChars, rightChars, unifiedWidth, splitWidth = 0) {
    if (this.sideBySide) {
      const metrics = this.sideBySideMetrics(size, leftChars, rightChars, splitWidth, this.hViewWidth || 0);
      const offset = Math.max(0, Math.min(this.hOffset || 0, metrics.maxOffset));
      if (Math.abs(offset - this.hOffset) > 0.01) this.hOffset = offset;
      this.hMaxOffset = metrics.maxOffset;
      const list = v_virtual_list(id, rows.length, rowHeight(size), (i) => String(i),
        (range) => rows.slice(range.start, range.end).map((row) =>
          this.diffRow(row, t, size, lang, leftChars, rightChars, offset))).size_full();
      return div().id(id + "-x").size_full().relative().overflow_hidden()
        .on_size_change((s, cx) => {
          if (Math.abs(this.hViewWidth - s.width) > 0.5) { this.hViewWidth = s.width; cx.notify(); }
        })
        .on_scroll_wheel((e, cx) => this.handleDiffWheel(e, metrics.maxOffset, cx))
        .on_window_mouse_move((e, cx) => {
          const drag = this.hDrag;
          if (!drag) return;
          const dx = e.position.x - drag.startX;
          const next = drag.travel > 0 ? drag.startOffset + (dx / drag.travel) * drag.maxOffset : drag.startOffset;
          this.setHOffset(next, drag.maxOffset, cx);
        })
        .on_window_mouse_up("left", (_e, cx) => {
          if (!this.hDrag) return;
          this.hDrag = null;
          cx.notify();
        })
        .child(list)
        .child(this.sideBySideScrollbar(id, t, offset, metrics.maxOffset, metrics));
    }
    const list = v_virtual_list(id, rows.length, rowHeight(size), (i) => String(i),
      (range) => rows.slice(range.start, range.end).map((row) =>
        this.unifiedDiffRow(row, t, size, leftChars))).size_full();
    const viewport = div().id(id + "-x").size_full();
    const minWidth = Math.max(300, unifiedWidth * charWidth(size) + this.gutter(size, leftChars) + 20);
    return viewport.overflow_x_scrollbar().child(div().w_full().min_w(minWidth).h_full().child(list));
  }

  diffState(lines) {
    if (!this.sideBySide) {
      const rows = unifiedRows(lines);
      const longest = Math.max(0, ...rows.map((row) => displayColumns(row.text)));
      const gutter = Math.max(4, String(Math.max(0, ...rows.map((row) => row.number ?? 0))).length);
      return { rows, oldChars: gutter, newChars: gutter, unifiedWidth: longest };
    }
    const rows = diffRows(lines);
    const numbers = (side) => Math.max(0, ...rows.map((row) => row[side]?.number ?? 0));
    const longest = (side) => Math.max(0, ...rows.map((row) => row[side] ? displayColumns(row[side].text) : 0));
    return {
      rows,
      oldChars: Math.max(4, String(numbers("left")).length),
      newChars: Math.max(4, String(numbers("right")).length),
      splitWidth: Math.max(longest("left"), longest("right")),
    };
  }

  selectCommit(hash, cx) {
    const g = this.graph, context = this.context, root = this.root, on = this.on;
    const info = g?.commits.find((c) => c.hash === hash);
    if (!info || !root || !context) return;
    if (this.commit && this.commit.hash === hash && !this.commit.error) return;
    const seq = ++this.commitSeq;
    this.commitDiffSeq = (this.commitDiffSeq || 0) + 1;
    const state = {
      hash, subject: info.subject || "", author: info.author || "", time: info.time,
      parents: info.parents.slice(), files: [], open: null, rows: [],
      oldGutterChars: 4, newGutterChars: 4, unifiedWidth: 0, splitWidth: 0, loading: true, diffLoading: false, error: null, note: null,
    };
    this.commit = state;
    this.hOffset = 0; this.hDrag = null;
    this.wheel = { axis: null, accX: 0, accY: 0, at: 0 };
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const base = state.parents[0] || null;
        const statusArgs = base
          ? [...READ, "diff", "--name-status", "-z", "--no-renames", base, hash]
          : [...READ, "diff-tree", "--root", "-r", "--no-commit-id", "--name-status", "-z", "--no-renames", hash];
        const numArgs = base
          ? [...READ, "diff", "--numstat", "-z", "--no-renames", base, hash]
          : [...READ, "diff-tree", "--root", "-r", "--no-commit-id", "--numstat", "-z", "--no-renames", hash];
        const [sr, nr] = await Promise.all([
          exec("git", statusArgs, { cwd: root, on }),
          exec("git", numArgs, { cwd: root, on }),
        ]);
        if (this.commit !== state || this.commitSeq !== seq || this.context !== context) return;
        if (sr.code !== 0) throw new Error((sr.stderr || sr.stdout).trim() || "git diff failed");
        if (nr.code !== 0) throw new Error((nr.stderr || nr.stdout).trim() || "git diff failed");
        const files = commitFileRows(sr.stdout, nr.stdout);
        state.files = files;
        state.loading = false;
      } catch (e) {
        if (this.commit === state && this.commitSeq === seq && this.context === context) {
          state.loading = false;
          state.error = String(e);
        }
      }
      cx.notify();
    });
  }

  pickCommitFile(path, cx) {
    const state = this.commit;
    if (!state || state.loading || state.error || state.open === path) return;
    state.open = path;
    state.rows = [];
    state.note = null;
    this.hOffset = 0; this.hDrag = null;
    this.wheel = { axis: null, accX: 0, accY: 0, at: 0 };
    this.loadCommitDiff(state, cx);
  }

  loadCommitDiff(state, cx) {
    const path = state.open;
    if (!path) return;
    const base = state.parents[0] || null, hash = state.hash;
    const context = this.context, root = this.root, on = this.on;
    const seq = ++this.commitDiffSeq;
    state.diffLoading = true;
    state.note = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const args = base
          ? [...READ, "diff", "--no-ext-diff", "--no-textconv", "--no-color", base, hash, "--", path]
          : [...READ, "show", "--format=", "--no-ext-diff", "--no-textconv", "--no-color", hash, "--", path];
        const r = await exec("git", args, { cwd: root, on });
        if (this.commit !== state || this.commitDiffSeq !== seq || state.open !== path || this.context !== context) return;
        if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || "git diff failed");
        const file = state.files.find((f) => f.path === path);
        const parsed = this.diffState(diffLinesFrom(r.stdout, file));
        state.rows = parsed.rows;
        state.oldGutterChars = parsed.oldChars;
        state.newGutterChars = parsed.newChars;
        state.unifiedWidth = parsed.unifiedWidth;
        state.splitWidth = parsed.splitWidth ?? 0;
        state.diffLoading = false;
        state.note = null;
      } catch (e) {
        if (this.commit === state && this.commitDiffSeq === seq && state.open === path && this.context === context) {
          state.diffLoading = false;
          state.rows = [];
          state.note = `Cannot preview this diff: ${String(e)}`;
        }
      }
      cx.notify();
    });
  }

  backToGraph(cx) {
    this.commit = null;
    this.commitSeq++;
    this.commitDiffSeq++;
    cx.notify();
  }

  tabButton(t, value, label, cx) {
    const active = this.tab === value;
    return div().id(`changes-tab-${value}`).px(8).py(3).rounded(6).cursor_pointer()
      .when(active, (e) => e.bg(t.selected))
      .when(!active, (e) => e.hover((s) => s.bg(t.hover)))
      .on_click((_e, cx) => this.setTab(value, cx))
      .child(div().text_size(12).when(active, (e) => e.text_color(t.foreground)).when(!active, (e) => e.text_color(t.muted)).child(label));
  }

  scopeButton(t, value, label, cx) {
    const active = this.scope === value;
    return div().id(`graph-scope-${value}`).px(7).py(3).rounded(6).cursor_pointer()
      .when(active, (e) => e.bg(t.selected))
      .when(!active, (e) => e.hover((s) => s.bg(t.hover)))
      .on_click((_e, cx) => this.setScope(value, cx))
      .child(div().text_size(11).when(active, (e) => e.text_color(t.foreground)).when(!active, (e) => e.text_color(t.muted)).child(label));
  }

  header(t, add, del, bare, cx) {
    return h_flex().h(bare ? 32 : 42).flex_none().px(bare ? 10 : 14).gap(6).items_center()
      .when(!bare, (el) => el.border_b(1).border_color(t.border))
      .when(this.graphEnabled, (el) => el
        .child(this.tabButton(t, "changes", "Changes", cx))
        .child(this.tabButton(t, "graph", "Graph", cx)))
      .when(!this.graphEnabled, (el) => el.child(div().font_medium().child("Changes")))
      .child(div().flex_1())
      .when(this.tab === "changes", (el) => el
        .child(div().px(5).py(1).rounded(4).border_1().border_color(t.border).text_size(10).text_color(t.muted).child(`${this.files.length} files`))
        .child(div().text_size(11).text_color(t.ansi2).child(`+${add}`))
        .child(div().text_size(11).text_color(t.ansi1).child(`−${del}`)));
  }

  graphCell(segs, laneW, gutterW, t, { hollow = false } = {}) {
    const mid = (lane) => lane * laneW + Math.floor(laneW / 2);
    const dot = laneW >= 8 ? 8 : 6;
    const half = GRAPH_ROW / 2;
    const turn = Math.max(3, Math.min(half - 1, laneW - dot / 2 - 1, 20));
    const k = 0.5522847498307936;
    const pad = 2;
    const Y = half, R = turn;
    const color = (lane) => t[LANE_COLORS[lane % LANE_COLORS.length]] || t.muted;
    const paths = new Map();
    let dashed = null;
    const builderFor = (c) => {
      let b = paths.get(c);
      if (!b) { b = PathBuilder.stroke(2); paths.set(c, b); }
      return b;
    };
    const dashBuilder = () => dashed ??= PathBuilder.stroke(2).dash_array([4, 4]);
    const cells = [];
    for (const seg of segs) {
      const c = color(seg.c);
      if (seg.k === "dot") {
        const base = div().absolute().left(mid(seg.lane) - dot / 2).top(half - dot / 2).w(dot).h(dot).rounded(dot / 2);
        if (seg.synthetic) cells.push(base.border_2().border_color(t.muted));
        else cells.push(hollow ? base.border_2().border_color(c) : base.bg(c));
      } else if (seg.k === "h") {
        // Drawn as part of its elbow.
      } else if (seg.k === "v") {
        const x = mid(seg.lane);
        const y0 = (seg.y0 === 0 ? -pad : seg.y0) + pad;
        const y1 = (seg.y1 === GRAPH_ROW ? GRAPH_ROW + pad : seg.y1) + pad;
        (seg.dash ? dashBuilder() : builderFor(c)).move_to(x, y0).line_to(x, y1);
      } else {
        const x = mid(seg.lane), nx = mid(seg.node ?? seg.lane);
        const dir = seg.h === "right" ? 1 : -1;
        const b = seg.dash ? dashBuilder() : builderFor(c);
        if (seg.v === "up") {
          b.move_to(x, 0).line_to(x, Y - R + pad)
            .cubic_bezier_to(x + dir * R, Y + pad, x, Y - R + k * R + pad, x + dir * (R - k * R), Y + pad)
            .line_to(nx, Y + pad);
        } else {
          b.move_to(nx, Y + pad).line_to(x + dir * R, Y + pad)
            .cubic_bezier_to(x, Y + R + pad, x + dir * (R - k * R), Y + pad, x, Y + R - k * R + pad)
            .line_to(x, GRAPH_ROW + pad * 2);
        }
      }
    }
    const painted = [];
    if (globalThis.window?.paint_path) {
      for (const [c, builder] of paths) {
        painted.push(globalThis.window.paint_path(builder.build(), Background.solid(c)).absolute().left(0).top(-pad).w(gutterW).h(GRAPH_ROW + pad * 2));
      }
      if (dashed) {
        painted.push(globalThis.window.paint_path(dashed.build(), Background.solid(t.muted)).absolute().left(0).top(-pad).w(gutterW).h(GRAPH_ROW + pad * 2));
      }
    }
    return div().relative().w(gutterW).h(GRAPH_ROW).flex_none().children([...painted, ...cells]);
  }

  commitDetail(t, cx) {
    const c = this.commit;
    const mono = settings().font_family ?? "JetBrains Mono";
    const statusColor = (s) => s === "A" ? t.ansi2 : s === "D" ? t.ansi1 : t.blocked;
    const countText = c.loading ? "Loading…" : `${c.files.length} ${c.files.length === 1 ? "file" : "files"}`;
    const meta = v_flex().flex_none().px(10).py(8).gap(3).border_b(1).border_color(t.border)
      .child(div().text_size(12).font_medium().text_color(t.foreground).child(c.subject || "(no subject)"))
      .child(h_flex().gap(8).items_center()
        .child(div().text_size(10.5).text_color(t.dim).font_family(mono).child(c.hash.slice(0, 7)))
        .child(div().text_size(10.5).text_color(t.dim).truncate().child(c.author || ""))
        .child(div().flex_1())
        .child(div().px(5).py(1).rounded(4).border_1().border_color(t.border).text_size(10).text_color(t.muted).child(countText))
        .child(div().text_size(10.5).text_color(t.dim).child(shortTime(c.time))));
    const content = [meta];
    if (c.loading) content.push(div().p(12).text_size(12).text_color(t.dim).child("Loading files…"));
    else if (c.error) content.push(div().p(12).text_size(12).text_color(t.ansi1).child(c.error));
    else if (!c.files.length) content.push(div().p(12).text_size(12).text_color(t.dim).child("No file changes in this commit"));
    else {
      content.push(v_flex().p(6).children(c.files.slice(0, 500).map((f) => {
        const parts = f.path.split("/"), name = parts.pop();
        return h_flex().id(`commit-file-${f.path}`).w_full().h(28).flex_none().px(8).gap(8).items_center().rounded(7).cursor_pointer().when(c.open === f.path, (e) => e.bg(t.selected)).hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.pickCommitFile(f.path, cx))
          .child(div().w(14).text_size(11).text_color(statusColor(f.status)).child(f.status))
          .child(h_flex().flex_1().min_w(0).child(div().text_color(t.dim).truncate().child(parts.length ? parts.join("/") + "/" : "")).child(div().max_w(260).min_w(0).truncate().child(name)))
          .when(f.add > 0, (e) => e.child(div().text_size(11).text_color(t.ansi2).child(`+${f.add}`)))
          .when(f.del > 0, (e) => e.child(div().text_size(11).text_color(t.ansi1).child(`−${f.del}`)));
      })));
      if (c.files.length > 500) content.push(div().px(12).py(4).text_size(10).text_color(t.dim).child("Showing the first 500 changed files"));
    }
    const filesPane = div().size_full().min_h(0).relative()
      .child(v_flex().id("commit-files-scroll").absolute().inset_0().overflow_y_scroll().children(content))
      .child(Scrollbar.vertical("commit-files-scroll").absolute().inset_0());
    if (!c.open || c.loading) return filesPane;
    return v_resizable("my-changes-commit-detail").size_full().min_h(0)
      .child(resizable_panel().size(150).size_range(70, 420).child(filesPane))
      .child(resizable_panel().child(this.commitDiffView(t, cx)));
  }

  commitDiffView(t, cx) {
    const c = this.commit, size = settings().font_size, mono = settings().font_family ?? "JetBrains Mono";
    const file = c.files.find((f) => f.path === c.open);
    if (!file) return div().size_full().min_h(0).p(12).text_size(12).text_color(t.dim).child("Select a file to view its diff");
    const sc = file.status === "A" ? t.ansi2 : file.status === "D" ? t.ansi1 : t.blocked;
    const header = h_flex().h(32).flex_none().px(10).gap(8).items_center().border_b(1).border_color(t.border).bg(t.raised)
      .child(div().flex_1().min_w(0).truncate().text_size(11.5).font_medium().child(file.path))
      .child(div().text_size(11).text_color(t.ansi2).child(`+${file.add}`))
      .child(div().text_size(11).text_color(t.ansi1).child(`−${file.del}`))
      .child(div().px(5).py(1).rounded(4).bg(sc + "26").text_size(10).text_color(sc).child(file.status));
    const diffRoot = div().flex_1().min_h(0).relative().font_family(mono).text_size(size);
    if (c.rows.length) {
      diffRoot.child(this.diffList("commit-diff", c.rows, t, size, languageFor(c.open),
        c.oldGutterChars, c.newGutterChars, c.unifiedWidth, c.splitWidth))
        .child(Scrollbar.vertical("commit-diff").viewport_from_layout().absolute().inset_0());
    } else if (c.diffLoading) diffRoot.child(div().p(12).text_size(12).text_color(t.dim).child("Loading diff…"));
    else if (c.note) diffRoot.child(div().p(12).text_size(12).text_color(t.ansi1).child(c.note));
    else diffRoot.child(div().p(12).text_size(12).text_color(t.dim).child("No text diff available"));
    return v_flex().size_full().min_h(0).overflow_hidden().child(header).child(diffRoot);
  }

  graphBody(t, cx) {
    const g = this.graph, mono = settings().font_family ?? "JetBrains Mono";
    const rows = g?.rows ?? [], laneW = g?.laneW ?? 24, gutterW = g?.gutterW ?? 32;
    const offset = g?.offset ?? 0;
    const showUncommitted = offset === 1;
    const total = rows.length;
    const row = (i) => {
      if (showUncommitted && i === 0) {
        return h_flex().id("graph-uncommitted").w_full().h(GRAPH_ROW).flex_none().items_center().gap(6).pl(6).pr(14).bg(t.raised).cursor_pointer()
          .child(this.graphCell(g.rows[0], laneW, gutterW, t))
          .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.muted).child(`Uncommitted changes (${this.files.length})`));
      }
      const commit = g.commits[i - offset];
      if (!commit) return div().h(GRAPH_ROW).flex_none();
      const isHead = Boolean(commit.isHead);
      const lane = g.commitLanes?.[i] ?? 0;
      const laneColor = t[LANE_COLORS[lane % LANE_COLORS.length]] || t.muted;
      const refs = commit.refs.slice(0, 3), extra = commit.refs.length - refs.length;
      return h_flex().w_full().h(GRAPH_ROW).flex_none().items_center().gap(6).pl(6).pr(14).cursor_pointer()
        .when(Boolean(this.commit && this.commit.hash === commit.hash), (e) => e.bg(t.selected))
        .child(this.graphCell(g.rows[i], laneW, gutterW, t, { hollow: isHead }))
        .child(div().w(46).flex_none().text_size(10.5).text_color(t.dim).font_family(mono).child(commit.hash.slice(0, 7)))
        .children(refs.map((ref) => {
          const refLane = ref.kind === "branch" && ref.colorLane != null ? ref.colorLane : lane;
          const refColor = t[LANE_COLORS[refLane % LANE_COLORS.length]] || t.muted;
          let borderColor, textColor, fill = null;
          if (ref.fill) { borderColor = refColor; textColor = t.background; fill = refColor; }
          else if (ref.kind === "branch") { borderColor = refColor; textColor = t.foreground; }
          else if (ref.kind === "tag") { borderColor = t.ansi3; textColor = t.ansi3; }
          else { borderColor = t.muted; textColor = t.muted; }
          return h_flex().flex_none().px(6).py(2).rounded(6).border_1().border_color(borderColor)
            .when(Boolean(fill), (e) => e.bg(fill))
            .child(div().max_w(150).truncate().text_size(10.5).text_color(textColor).when(Boolean(ref.fill), (e) => e.font_medium()).child(ref.fill && ref.label !== "HEAD" ? `HEAD:${ref.label}` : ref.label));
        }))
        .when(extra > 0, (e) => e.child(div().flex_none().text_size(10).text_color(t.dim).child(`+${extra}`)))
        .child(div().flex_1().min_w(0).truncate().text_size(12).child(commit.subject || "(no subject)"))
        .child(div().flex_none().text_size(10.5).text_color(t.dim).child(shortTime(commit.time)));
    };
    let emptyText = "No commits";
    if (!this.root) emptyText = this.error || "No folder";
    else if (!g || (g.loading && !g.commits.length)) emptyText = "Loading commits…";
    else if (g.error) emptyText = g.error;
    const toolbar = h_flex().h(32).flex_none().px(8).gap(4).items_center().border_b(1).border_color(t.border)
      .child(this.scopeButton(t, "all", "All branches", cx))
      .child(this.scopeButton(t, "current", "Current branch", cx))
      .child(div().flex_1())
      .when(Boolean(g?.loading), (e) => e.child(div().text_size(10.5).text_color(t.dim).child("Loading…")))
      .child(h_flex().id("graph-refresh").px(6).py(2).rounded(5).cursor_pointer().hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => this.reloadGraph(cx, { force: true }))
        .child(div().text_size(11).text_color(t.muted).child("Refresh")));
    const listBody = total
      ? div().flex_1().min_h(0).relative()
        .child(div().id("graph-list-x").size_full().overflow_hidden()
          .child(v_virtual_list("graph-list", total, GRAPH_ROW, (i) => showUncommitted && i === 0 ? "uncommitted" : (g.commits[i - offset]?.hash ?? String(i)), (range) => {
            const out = [];
            for (let i = range.start; i < range.end; i++) out.push(row(i));
            return out;
          }).on_item_click((k, cx) => {
            if (k === "uncommitted") this.setTab("changes", cx);
            else this.selectCommit(k, cx);
          }).size_full()))
        .child(Scrollbar.vertical("graph-list").viewport_from_layout().absolute().inset_0())
      : div().flex_1().min_h(0).p(12).text_size(12).text_color(t.dim).child(emptyText);
    const graphPane = v_flex().size_full().min_h(0).overflow_hidden()
      .when(Boolean(g?.error && total), (e) => e.child(div().px(10).py(4).text_size(10.5).text_color(t.ansi1).child(g.error)))
      .child(listBody)
      .when(Boolean(g?.hasMore), (e) => e.child(h_flex().h(30).flex_none().justify_center().items_center().border_t(1).border_color(t.border)
        .child(div().id("graph-more").px(12).py(3).rounded(6).cursor_pointer().hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => this.loadMoreGraph(cx))
          .child(div().text_size(11).text_color(t.accent).child(g.loading ? "Loading…" : "Load more")))));
    const detail = this.commit
      ? this.commitDetail(t, cx)
      : div().size_full().flex().items_center().justify_center().p(12).text_size(12).text_color(t.dim).child("Click a commit to view its changed files");
    return v_flex().flex_1().min_h(0).overflow_hidden()
      .child(toolbar)
      .child(v_resizable("my-changes-graph").flex_1().min_h(0)
        .child(resizable_panel().size(360).size_range(120, 800).child(graphPane))
        .child(resizable_panel().child(detail)));
  }

  render(cx) {
    if (key() !== this.context?.key) this.refresh(cx);
    else this.refreshIfDue(cx);
    if (this.tab === "graph" && this.root && this.context) this.ensureGraph(cx);
    const t = theme(), size = settings().font_size, lang = languageFor(this.open), add = this.files.reduce((n, f) => n + f.add, 0), del = this.files.reduce((n, f) => n + f.del, 0);
    const enabled = Boolean(this.message.trim() && this.root && !this.busy && !this.loading);
    const bare = props()?.bare === true;
    const root = v_flex().id("changes").size_full().min_h(0).overflow_hidden().text_color(t.foreground).text_size(13)
      .when(!bare, el => el.rounded(10).bg(t.background).border_1().border_color(t.border))
      .track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (e.key === "escape" && this.typing) { this.typing = false; this.handle.focus(); cx.stop_propagation(); cx.notify(); }
      });
    const withHeader = root.child(this.header(t, add, del, bare, cx));
    if (this.tab === "graph") return withHeader.child(this.graphBody(t, cx));
    return withHeader
      // overflow_y_scrollbar() wraps the list, so its flex sizing never reached the panel's layout.
      .child(div().flex_1().min_h(44).max_h(this.files.length * 28 + 12).relative().border_b(1).border_color(t.border)
        .child(v_flex().id("changes-list").absolute().inset_0().overflow_y_scroll().p(6).children(this.files.map((f) => {
        const parts = f.path.split("/"), name = parts.pop();
        return h_flex().id(`change-${f.path}`).h(28).flex_none().px(8).gap(8).items_center().rounded(7).cursor_pointer().when(this.open === f.path, (e) => e.bg(t.selected)).hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.pick(f.path, cx))
          .child(div().w(14).text_size(11).text_color(f.status === "A" ? t.ansi2 : f.status === "D" ? t.ansi1 : f.status === "U" ? t.ansi1 : t.blocked).child(f.status))
          .child(h_flex().flex_1().min_w(0).child(div().text_color(t.dim).truncate().child(parts.length ? parts.join("/") + "/" : "")).child(div().max_w(260).min_w(0).truncate().child(name)))
          .when(f.add > 0, (e) => e.child(div().text_size(11).text_color(t.ansi2).child(`+${f.add}`))).when(f.del > 0, (e) => e.child(div().text_size(11).text_color(t.ansi1).child(`−${f.del}`)));
      })).when(!this.files.length, (e) => e.child(div().p(8).text_color(t.dim).child(this.error || (this.loading ? "Loading changes…" : this.root ? "No uncommitted changes" : "No folder")))))
        .child(Scrollbar.vertical("changes-list").absolute().inset_0()))
      .when(this.limited, el => el.child(div().px(12).py(4).text_size(11).text_color(t.dim).child("Showing the first 1,000 changed files")))
      .when(Boolean(this.sideBySide && this.open && this.files.find((f) => f.path === this.open)), (e) => {
        const file = this.files.find((f) => f.path === this.open);
        const statusColor = file.status === "A" ? t.ansi2 : file.status === "D" || file.status === "U" ? t.ansi1 : t.blocked;
        return e.child(h_flex().h(36).flex_none().px(12).gap(8).items_center().border_b(1).border_color(t.border).bg(t.raised)
          .child(div().flex_1().min_w(0).truncate().text_size(12).font_medium().child(file.path))
          .child(div().text_size(11).text_color(t.ansi2).child(`+${file.add}`))
          .child(div().text_size(11).text_color(t.ansi1).child(`−${file.del}`))
          .child(div().px(5).py(1).rounded(4).bg(statusColor + "26").text_size(10).text_color(statusColor).child(file.status)));
      })
      .child(div().flex_1().min_h(0).relative().font_family(settings().font_family ?? "JetBrains Mono").text_size(size)
        .child(this.diffList("changes-diff", this.rows, t, size, lang,
          this.oldGutterChars, this.newGutterChars, this.unifiedWidth, this.splitWidth))
        .child(Scrollbar.vertical("changes-diff").viewport_from_layout().absolute().inset_0())
        .when(!this.open && this.files.length > 0, (e) => e.child(div().absolute().top(6).px(12).text_size(11).text_color(t.dim).child("Select a file to view its changes"))))
      .when(Boolean(this.note), (e) => e.child(div().px(10).pb(8).text_size(11).text_color(t.ansi1).child(this.note)))
      .child(h_flex().flex_none().p(10).gap(8).border_t(1).border_color(t.border)
        .child(div().id("commit-message").flex_1().min_w(0).h(32).px(10).flex().items_center().rounded(8).border_1().border_color(this.typing ? t.accent : t.border).cursor_text().on_mouse_down("left", (_e, cx) => cx.stop_propagation()).child(Input.new(this.input).h_full().text_size(12).text_color(t.foreground)))
        .child(div().id("commit").h(32).px(14).flex().items_center().rounded(8).bg(enabled ? t.solid : t.raised).text_color(enabled ? t.solid_foreground : t.dim).text_size(12).when(enabled, (e) => e.cursor_pointer()).on_click((_e, cx) => this.commit(cx)).child(this.busy ? "Committing…" : "Commit")));
  }
}
