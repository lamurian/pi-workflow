import type { SlopConfig } from "./slop-config.ts";

/** Brainstorming behavior configuration. */
export interface BrainstormConfig {
  /** Skip the pre-commit/pre-push/env questionnaire. @default false */
  skipQuestionnaire?: boolean;
  /** Questionnaire topics to skip ("pre-commit", "pre-push", "env-management"). */
  skipTopics?: string[];
  /** Skip the ADR -> Spec -> Plan ceremony for small changes. @default false */
  skipCeremony?: boolean;
}

/** Scoped suite entry: argv or {argv, scope?, cwd?}. */
export type ScopedTestEntry =
  | string[]
  | { argv: string[]; scope?: "files" | "packages" | "full"; cwd?: string };

/** Full suite entry: argv or {argv, cwd?}. */
export type FullTestEntry = string[] | { argv: string[]; cwd?: string };

/** Implementation (TDD) behavior configuration. */
export interface ImplementConfig {
  /** Require a failing test before implementation. @default true */
  enforceTdd?: boolean;
  /** Custom test command override. */
  testCommand?: string;
  /** Test command overrides as argv arrays; skips manifest detection. */
  testCommands?: string[][];
  /** Suite config; cwd is repo-relative. */
  tests?: {
    scoped?: ScopedTestEntry[];
    full?: FullTestEntry[];
  };
  /** Named commands: name -> non-empty argv array. */
  commands?: Record<string, string[]>;
  /** Slop gate configuration (partial, defaults via resolveSlopConfig). */
  slop?: Partial<SlopConfig>;
}

/** Finalize behavior configuration (positive integers only). */
export interface FinalizeConfig {
  /** Per-task path cap. @default 10 */
  maxPathsPerTask?: number;
  /** Per-task assertion cap. */
  maxAssertionsPerTask?: number;
  /** Cap on manual assertions. */
  maxManualAssertions?: number;
  /** Per-task size cap in bytes. */
  maxTaskBytes?: number;
}

/** Timeout budgets in milliseconds (positive integers only). */
export interface TimeoutsConfig {
  commitMs?: number;
  suiteMs?: number;
  implementMs?: number;
}

/** Timeouts keys that must be positive integers. */
export const TIMEOUT_KEYS = ["commitMs", "suiteMs", "implementMs"] as const;

/** Cognoscere research depths, from cheapest to most thorough. */
export const COGNOSCERE_DEPTHS = ["quick", "standard", "deep"] as const;

/** Pi thinking levels accepted for the cognoscere child. */
export const COGNOSCERE_THINKING_LEVELS = ["minimal", "low", "medium", "high", "xhigh"] as const;

/** Cognoscere keys that must be positive integers. */
export const COGNOSCERE_POSITIVE_INT_KEYS = [
  "timeoutMs",
  "maxCallsPerPhase",
  "maxConcurrency",
] as const;

/** Knowledge-base research (cognoscere tool) configuration. */
export interface CognoscereConfig {
  /** Enable the cognoscere tool. @default true */
  enabled?: boolean;
  /** Default research depth. @default "standard" */
  defaultDepth?: (typeof COGNOSCERE_DEPTHS)[number];
  /** Thinking level for the research child. @default "medium" */
  thinking?: (typeof COGNOSCERE_THINKING_LEVELS)[number];
  /** Child timeout budget in milliseconds. @default 180000 */
  timeoutMs?: number;
  /** Per-phase spawn cap. @default 5 */
  maxCallsPerPhase?: number;
  /** Parallel read-only child cap, at most 3. @default 3 */
  maxConcurrency?: number;
  /** Allow the child to ingest staged notes into the KB. @default true */
  allowIngest?: boolean;
  /** Re-run a deficient quick research job once at standard depth. @default true */
  autoEscalate?: boolean;
  /**
   * Canonical `provider/id` model for the research child; defaults to the
   * parent session's model.
   */
  model?: string;
}

/** Top-level workflow configuration from workflow.json. */
export interface WorkflowConfig {
  timeouts?: TimeoutsConfig;
  brainstorm?: BrainstormConfig;
  implement?: ImplementConfig;
  finalize?: FinalizeConfig;
  cognoscere?: CognoscereConfig;
}

/** Finalize keys that must be positive integers. */
export const FINALIZE_LIMIT_KEYS = [
  "maxPathsPerTask",
  "maxAssertionsPerTask",
  "maxManualAssertions",
  "maxTaskBytes",
] as const;

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isArgv(v: unknown): v is string[] {
  return Array.isArray(v) && v.length > 0 && v.every((s) => typeof s === "string");
}

function checkEntry(v: unknown, path: string, scoped: boolean, errors: string[]): void {
  if (isArgv(v)) return;
  if (!isObj(v)) {
    errors.push(`${path}: expected argv string array or { argv, ${scoped ? "scope?, " : ""}cwd? } object`);
    return;
  }
  const allowed = scoped ? ["argv", "scope", "cwd"] : ["argv", "cwd"];
  for (const k of Object.keys(v)) {
    if (!allowed.includes(k)) errors.push(`${path}.${k}: unknown key`);
  }
  if (!isArgv(v.argv)) errors.push(`${path}.argv: expected non-empty string array`);
  if (v.cwd !== undefined && typeof v.cwd !== "string") errors.push(`${path}.cwd: expected string`);
  if (scoped && v.scope !== undefined && !["files", "packages", "full"].includes(v.scope as string)) {
    errors.push(`${path}.scope: expected "files", "packages" or "full"`);
  }
}

/**
 * Validate a workflow config's implement.tests, implement.commands and finalize limits.
 *
 * @param config - Parsed workflow.json content.
 * @returns List of error strings, each naming the JSON path; empty when valid.
 */
export function validateWorkflowConfig(config: unknown): string[] {
  const errors: string[] = [];
  if (!isObj(config)) return ["$: expected object"];
  const impl = config.implement;
  if (impl !== undefined) {
    if (!isObj(impl)) errors.push("implement: expected object");
    else {
      const tests = impl.tests;
      if (tests !== undefined) {
        if (!isObj(tests)) errors.push("implement.tests: expected object");
        else {
          for (const kind of ["scoped", "full"] as const) {
            const list = tests[kind];
            if (list === undefined) continue;
            if (!Array.isArray(list)) {
              errors.push(`implement.tests.${kind}: expected array`);
              continue;
            }
            list.forEach((e, i) => checkEntry(e, `implement.tests.${kind}[${i}]`, kind === "scoped", errors));
          }
        }
      }
      const cmds = impl.commands;
      if (cmds !== undefined) {
        if (!isObj(cmds)) errors.push("implement.commands: expected object map");
        else {
          for (const [name, argv] of Object.entries(cmds)) {
            if (!isArgv(argv)) errors.push(`implement.commands.${name}: expected non-empty argv string array`);
          }
        }
      }
    }
  }
  const fin = config.finalize;
  if (fin !== undefined) {
    if (!isObj(fin)) errors.push("finalize: expected object");
    else {
      for (const k of FINALIZE_LIMIT_KEYS) {
        const v = fin[k];
        if (v === undefined) continue;
        if (typeof v !== "number" || !Number.isInteger(v) || v < 1) {
          errors.push(`finalize.${k}: expected positive integer`);
        }
      }
    }
  }
  const to = config.timeouts;
  if (to !== undefined) {
    if (!isObj(to)) errors.push("timeouts: expected object");
    else {
      for (const k of TIMEOUT_KEYS) {
        const v = to[k];
        if (v === undefined) continue;
        if (typeof v !== "number" || !Number.isInteger(v) || v < 1) {
          errors.push(`timeouts.${k}: expected positive integer`);
        }
      }
    }
  }
  const cog = config.cognoscere;
  if (cog !== undefined) {
    if (!isObj(cog)) errors.push("cognoscere: expected object");
    else {
      if (cog.enabled !== undefined && typeof cog.enabled !== "boolean") {
        errors.push("cognoscere.enabled: expected boolean");
      }
      if (cog.allowIngest !== undefined && typeof cog.allowIngest !== "boolean") {
        errors.push("cognoscere.allowIngest: expected boolean");
      }
      if (cog.autoEscalate !== undefined && typeof cog.autoEscalate !== "boolean") {
        errors.push("cognoscere.autoEscalate: expected boolean");
      }
      if (cog.defaultDepth !== undefined && !COGNOSCERE_DEPTHS.includes(cog.defaultDepth as never)) {
        errors.push(`cognoscere.defaultDepth: expected ${COGNOSCERE_DEPTHS.map((d) => `"${d}"`).join(", ")}`);
      }
      if (cog.thinking !== undefined && !COGNOSCERE_THINKING_LEVELS.includes(cog.thinking as never)) {
        errors.push(
          `cognoscere.thinking: expected ${COGNOSCERE_THINKING_LEVELS.map((t) => `"${t}"`).join(", ")}`,
        );
      }
      if (cog.model !== undefined) {
        if (typeof cog.model !== "string" || cog.model.trim() === "") {
          errors.push("cognoscere.model: expected non-empty string");
        }
      }
      for (const k of COGNOSCERE_POSITIVE_INT_KEYS) {
        const v = cog[k];
        if (v === undefined) continue;
        if (typeof v !== "number" || !Number.isInteger(v) || v < 1) {
          errors.push(`cognoscere.${k}: expected positive integer`);
        }
      }
      if (typeof cog.maxConcurrency === "number" && Number.isInteger(cog.maxConcurrency) && cog.maxConcurrency > 3) {
        errors.push("cognoscere.maxConcurrency: expected integer at most 3");
      }
    }
  }
  return errors;
}
