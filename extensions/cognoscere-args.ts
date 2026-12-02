// Argv, environment and paradocs-root plumbing for the cognoscere research
// child. Mirrors implementer-args.ts: the child runs `pi --mode rpc` with
// `--no-extensions` plus exactly the paradocs extension dirs its depth and
// capture pair needs, and its environment has every paradocs read-only switch
// stripped so a single end-of-run ingest is allowed.

import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { resolveChildThinking } from "./process-utils.ts";
import { unitSessionFile, type UnitSessionSpec } from "./unit-session.ts";

/** Cost/thoroughness input of one research job. */
export type CognoscereDepth = "quick" | "standard" | "deep";

/** How much the child may write to the knowledge base. */
export type CognoscereCapture = "none" | "stage" | "ingest";

/** Environment keys the child must never inherit (hardcoded, not configurable). */
export const COGNOSCERE_STRIPPED_ENV = [
  "PARADOCS_READONLY",
  "PI_UNIT_FILE",
  "PI_CONTRACT_GUARD_FILE",
] as const;

/** Env key naming the running research job. */
export const COGNOSCERE_JOB_ENV = "PI_COGNOSCERE_JOB";

/** Env var overriding the paradocs package directory. */
export const PARADOCS_DIR_ENV = "PI_PARADOCS_DIR";

/** Subdirectory of a paradocs package that holds its extension dirs. */
const PARADOCS_EXTENSIONS_SUBDIR = "extensions";

/** KB search tools every depth may call, quick included. */
export const KB_READ_TOOLS: readonly string[] = [
  "search_para_docs",
  "list_para_tags",
  "gather_evidence",
  "get_evidence",
];

/** Note-file reads granted at standard and deep depth, never at quick. */
export const KB_FILE_TOOLS: readonly string[] = ["read"];

/** Citation resolution granted at standard and deep depth, because staging needs it. */
export const CITATION_TOOLS: readonly string[] = ["resolve_citation"];

/** Citation verification tools granted only at deep depth. */
export const KB_VERIFY_TOOLS: readonly string[] = ["verify_quote", "verify_source"];

/** Web evidence tools granted at standard and deep depth. */
export const WEB_TOOLS: readonly string[] = ["web_search", "summarize_link"];

/** Staging tools granted when capture is stage or ingest. */
export const STAGE_TOOLS: readonly string[] = ["stage_para_docs", "validate_frontmatter"];

/** Ingest tool granted when capture is ingest. */
export const INGEST_TOOLS: readonly string[] = ["ingest_para_outbox"];

/** Paradocs extension directory names, loaded via `-e` per depth/capture pair. */
export const PARADOCS_EXTENSION_NAMES = {
  recall: "para-recall",
  knowledge: "para-knowledge",
  evidence: "para-evidence",
  webSearch: "web-search",
  linkSummarizer: "link-summarizer",
  outbox: "para-outbox",
  yamlEnforcer: "yaml-enforcer",
} as const;

/** Parsed settings plus the file they came from (relative packages resolve against its dir). */
export interface PiSettingsSnapshot {
  /** Absolute path of the pi settings file. */
  path?: string;
  /** Parsed settings JSON. */
  data: unknown;
}

/** Reader for the pi settings file; injectable for tests. */
export type ReadSettings = () => unknown;

/**
 * Normalize whatever the settings reader returned into a snapshot.
 *
 * Accepts `{ path, data }`, `{ path, settings }` or a bare parsed settings
 * object (no path ⇒ relative package entries resolve against the cwd).
 *
 * @param raw - Value returned by the settings reader.
 * @returns A snapshot, or undefined when nothing usable was returned.
 */
function normalizeSettings(raw: unknown): PiSettingsSnapshot | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return undefined;
  const rec = raw as Record<string, unknown>;
  const data = rec.data ?? rec.settings;
  const settingsPath = rec.path ?? rec.settingsPath;
  if (data !== undefined && typeof settingsPath === "string") {
    return { path: settingsPath, data };
  }
  return { data: rec };
}

/**
 * Pull the package entry strings out of a parsed settings object.
 *
 * Supports `packages: ["..."]`, `packages: [{ source | path | name }]` and
 * `packages: { "<spec>": ... }`; anything else yields no entries.
 *
 * @param settings - Parsed settings JSON.
 * @returns The raw package spec strings, in declaration order.
 */
function packageSpecs(settings: unknown): string[] {
  if (typeof settings !== "object" || settings === null) return [];
  const packages = (settings as Record<string, unknown>).packages;
  const out: string[] = [];
  if (Array.isArray(packages)) {
    for (const entry of packages) {
      if (typeof entry === "string") {
        out.push(entry);
        continue;
      }
      if (typeof entry !== "object" || entry === null) continue;
      const rec = entry as Record<string, unknown>;
      const spec = rec.source ?? rec.path ?? rec.name;
      if (typeof spec === "string") out.push(spec);
    }
    return out;
  }
  if (typeof packages === "object" && packages !== null) {
    for (const key of Object.keys(packages)) out.push(key);
  }
  return out;
}

/**
 * Expand a package spec into an absolute directory path, or undefined when
 * the spec is not a local path (npm:/git:/https: specs are not directories).
 *
 * @param spec         - Raw package spec string.
 * @param settingsPath - Absolute settings file path, if known.
 * @returns Absolute directory path, or undefined for non-path specs.
 */
function specToDir(spec: string, settingsPath?: string): string | undefined {
  const trimmed = spec.trim();
  if (!trimmed) return undefined;
  if (/^(npm|git|https?|ssh):/i.test(trimmed)) return undefined;
  const raw = trimmed.startsWith("file:") ? trimmed.slice("file:".length) : trimmed;
  let expanded = raw;
  if (raw === "~") expanded = homedir();
  else if (raw.startsWith("~/")) expanded = join(homedir(), raw.slice(2));
  if (isAbsolute(expanded)) return resolve(expanded);
  const base = settingsPath ? dirname(settingsPath) : process.cwd();
  return resolve(base, expanded);
}

/**
 * Resolve the paradocs package root.
 *
 * `PI_PARADOCS_DIR` wins when set. Otherwise the pi settings `packages` list
 * is scanned for a package whose basename is `paradocs`; a relative entry is
 * resolved against the settings file's directory. Nothing found ⇒ undefined
 * (the caller degrades with a message naming the missing package).
 *
 * @param env          - Environment map (defaults to `process.env`).
 * @param readSettings - Settings reader (defaults to "no settings").
 * @returns Absolute paradocs package directory, or undefined.
 */
export function resolveParadocsRoot(
  env: Record<string, string | undefined> = process.env,
  readSettings: ReadSettings = () => undefined,
): string | undefined {
  const fromEnv = env[PARADOCS_DIR_ENV]?.trim();
  if (fromEnv) return resolve(fromEnv);

  const snapshot = normalizeSettings(readSettings());
  if (!snapshot) return undefined;
  for (const spec of packageSpecs(snapshot.data)) {
    const dir = specToDir(spec, snapshot.path);
    if (dir && basename(dir) === "paradocs") return dir;
  }
  return undefined;
}

/**
 * Build the environment for the research child.
 *
 * Inherited variables are copied as-is except the hardcoded read-only strip
 * list (`PARADOCS_READONLY`, `PI_UNIT_FILE`, `PI_CONTRACT_GUARD_FILE`):
 * leaving any of them set makes paradocs silently refuse to ingest.
 * `PI_COGNOSCERE_JOB` is set to the job label.
 *
 * @param env   - Inherited environment (defaults to `process.env`).
 * @param jobId - Value written to `PI_COGNOSCERE_JOB` (defaults to `cognoscere`).
 * @returns A fresh environment map for the child.
 */
export function buildCognoscereEnv(
  env: Record<string, string | undefined> = process.env,
  jobId = "cognoscere",
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) continue;
    if ((COGNOSCERE_STRIPPED_ENV as readonly string[]).includes(key)) continue;
    out[key] = value;
  }
  out[COGNOSCERE_JOB_ENV] = jobId;
  return out;
}

/**
 * Resolve the capture actually granted for a depth.
 *
 * `quick` is KB-only by definition, so any capture input degrades to `none`.
 *
 * @param depth   - Requested depth.
 * @param capture - Requested capture.
 * @returns The effective capture.
 */
export function effectiveCapture(
  depth: CognoscereDepth,
  capture: CognoscereCapture,
): CognoscereCapture {
  return depth === "quick" ? "none" : capture;
}

/**
 * The paradocs extension directory names a depth/capture pair needs.
 *
 * @param depth   - Requested depth.
 * @param capture - Requested capture.
 * @returns Ordered extension directory names (never duplicated).
 */
export function cognoscereExtensionNames(
  depth: CognoscereDepth,
  capture: CognoscereCapture,
): string[] {
  const names = PARADOCS_EXTENSION_NAMES;
  const out: string[] = [names.recall, names.knowledge];
  const effective = effectiveCapture(depth, capture);
  if (depth !== "quick") out.push(names.webSearch, names.linkSummarizer);
  if (depth === "deep") out.push(names.evidence);
  if (effective !== "none") out.push(names.outbox, names.yamlEnforcer);
  return [...new Set(out)];
}

/**
 * Absolute paths of the paradocs extension directories to load via `-e`.
 *
 * @param root  - Absolute paradocs package root.
 * @param depth - Requested depth.
 * @param capture - Requested capture.
 * @returns Absolute extension directory paths.
 */
export function cognoscereExtensionDirs(
  root: string,
  depth: CognoscereDepth,
  capture: CognoscereCapture,
): string[] {
  return cognoscereExtensionNames(depth, capture).map((name) =>
    join(root, PARADOCS_EXTENSIONS_SUBDIR, name),
  );
}

/**
 * The `--tools` grant for a depth/capture pair.
 *
 * Quick is search-only: no note-file reads, no web, no writes. Standard adds
 * note-file reads, citation resolution and web evidence, because it may stage
 * notes and must resolve every citekey it reports. Deep adds verification.
 *
 * @param depth   - Requested depth.
 * @param capture - Requested capture.
 * @returns Comma-separated tool names.
 */
export function cognoscereTools(depth: CognoscereDepth, capture: CognoscereCapture): string {
  const tools: string[] = [...KB_READ_TOOLS];
  if (depth !== "quick") tools.push(...KB_FILE_TOOLS, ...CITATION_TOOLS, ...WEB_TOOLS);
  if (depth === "deep") tools.push(...KB_VERIFY_TOOLS);
  const effective = effectiveCapture(depth, capture);
  if (effective !== "none") tools.push(...STAGE_TOOLS);
  if (effective === "ingest") tools.push(...INGEST_TOOLS);
  return [...new Set(tools)].join(",");
}

/**
 * Build the argv for the cognoscere research subprocess.
 *
 * Runs `pi --mode rpc` with an explicit session (dir/id, plus `--fork` when a
 * source session is named). `--no-extensions` disables discovery while one
 * `-e <dir>` loads each paradocs extension directory the depth/capture pair
 * needs. `--tools` carries the matching grant; `--offline` is passed only
 * when no web tools are granted (granting web search while offline would be
 * contradictory). The thinking level comes from
 * `resolveChildThinking("researcher", floor)` (default medium).
 *
 * @param root         - Absolute paradocs package root.
 * @param depth        - Requested depth.
 * @param capture      - Requested capture.
 * @param systemPrompt - Literal child prompt text.
 * @param modelRef     - Optional canonical `provider/id` model reference.
 * @param thinkingFloor - Optional escalation floor for `--thinking`.
 * @param session      - Optional persistent session spec.
 * @returns Array of CLI arguments for the child.
 */
export function buildCognoscereArgs(
  root: string,
  depth: CognoscereDepth,
  capture: CognoscereCapture,
  systemPrompt: string,
  modelRef?: string,
  thinkingFloor?: string,
  session?: UnitSessionSpec,
): string[] {
  const tools = cognoscereTools(depth, capture);
  const webGranted = tools.split(",").some((name) => WEB_TOOLS.includes(name));
  const args: string[] = ["--mode", "rpc"];
  if (session) {
    args.push("--session-dir", session.dir);
    if (session.forkFrom) {
      const source = unitSessionFile(session.dir, session.forkFrom);
      if (source) args.push("--fork", source);
    }
    args.push("--session-id", session.id);
  } else {
    args.push("--no-session");
  }
  args.push("--no-extensions");
  for (const dir of cognoscereExtensionDirs(root, depth, capture)) {
    args.push("-e", dir);
  }
  args.push("--no-skills");
  if (!webGranted) args.push("--offline");
  args.push(
    "--thinking", resolveChildThinking("researcher", thinkingFloor),
    "--tools", tools,
  );
  if (modelRef) args.push("--model", modelRef);
  if (systemPrompt.trim()) args.push("--append-system-prompt", systemPrompt);
  return args;
}
