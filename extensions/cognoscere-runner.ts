// One cognoscere research job: spawn a knowledge-base child over the RPC
// transport, steer it at the soft deadline, parse its trailing JSON report,
// and retry exactly once with the next thinking level up when it fails.

import { spawn } from "node:child_process";
import { getPiInvocation, resolveChildThinking } from "./process-utils.ts";
import { lastAssistantText } from "./implementer-report.ts";
import { COGNOSCERE_WRAP_UP_STEER_MESSAGE, SOFT_DEADLINE_RATIO } from "./unit-steers.ts";
import {
  buildCognoscereArgs, buildCognoscereEnv, effectiveCapture, resolveParadocsRoot,
  type CognoscereCapture, type CognoscereDepth, type ReadSettings,
} from "./cognoscere-args.ts";
import { parseCognoscereReport, renderCognoscereContext, type CognoscereReport } from "./cognoscere-report.ts";
import type { RpcExitInfo, RpcUnitClient } from "./rpc-unit-client.ts";
import type { UnitSessionSpec } from "./unit-session.ts";

/** Default research child wall clock, matching the documented config default. */
export const DEFAULT_COGNOSCERE_TIMEOUT_MS = 180_000;

/** A failed job is retried once (two spawns total); a third spawn never happens. */
export const COGNOSCERE_MAX_ATTEMPTS = 2;

/** Characters of the child's last assistant text kept for diagnosis. */
export const MAX_FINAL_TEXT_CHARS = 2_000;

/** Truthy progression used by the retry; escalation never passes max. */
const LADDER = ["minimal", "low", "medium", "high", "max"] as const;

export type { ReadSettings };
/** Options handed to the spawn factory. */
export interface CognoscereSpawnOptions {
  root: string; depth: CognoscereDepth; capture: CognoscereCapture;
  systemPrompt: string; task: string; cwd: string; env: Record<string, string>;
  jobId: string; thinking: string; modelRef?: string; session?: UnitSessionSpec;
}
/** The subset of the RPC client a research child needs. */
export type CognoscereChild = Pick<
  RpcUnitClient,
  "prompt" | "kill" | "shutdown" | "onEvent" | "onExit" | "rawStdout" | "stderrText"
>;

/** Injectable spawn seam; production resolves to {@link spawnCognoscereClient}. */
export type CognoscereSpawn = (options: CognoscereSpawnOptions) => CognoscereChild;
/** Progress milestone surfaced while a research job runs. */
export interface CognoscereMilestone {
  kind: "spawn" | "kb-miss" | "web-fallback" | "notes-staged" | "ingest" | "complete" | "retry" | "escalate" | "failed";
  attempt: number; thinking: string; message: string;
}
/** One research job request. */
export interface CognoscereJobOptions {
  systemPrompt: string; task: string; cwd: string;
  depth?: CognoscereDepth; capture?: CognoscereCapture;
  root?: string; env?: Record<string, string | undefined>; readSettings?: ReadSettings;
  modelRef?: string; thinking?: string; timeoutMs?: number; jobId?: string;
  signal?: AbortSignal; spawn?: CognoscereSpawn;
  onMilestone?: (milestone: CognoscereMilestone) => void;
}
/** Outcome of one research job. */
export interface CognoscereJobResult {
  ok: boolean; context?: string; report?: CognoscereReport; error?: string;
  attempts: number; thinking: string; depth: CognoscereDepth; capture: CognoscereCapture;
  timedOut?: boolean; missingReport?: boolean; finalText?: string;
}
/** Outcome of a single spawned attempt. */
interface AttemptResult { report?: CognoscereReport; error: string; timedOut: boolean; finalText: string }

/**
 * Resolve the research child timeout budget: PI_COGNOSCERE_TIMEOUT_MS, then
 * configured `cognoscere.timeoutMs`, then the 180 s default.
 * @param env - Environment map (defaults to `process.env`).
 * @param configuredMs - Optional `cognoscere.timeoutMs` from workflow.json.
 * @returns Positive timeout in milliseconds.
 */
export function getCognoscereTimeoutMs(
  env: Record<string, string | undefined> = process.env,
  configuredMs?: number,
): number {
  const parsed = Number(env.PI_COGNOSCERE_TIMEOUT_MS);
  if (Number.isFinite(parsed) && parsed > 0) return parsed;
  if (configuredMs !== undefined && Number.isFinite(configuredMs) && configuredMs > 0) return configuredMs;
  return DEFAULT_COGNOSCERE_TIMEOUT_MS;
}

/**
 * Escalate a thinking level one rung: medium→high, high→max, max stays max.
 * @param level - Current thinking level.
 * @returns The next thinking level.
 */
export function escalateThinking(level: string): string {
  const index = LADDER.indexOf(level as (typeof LADDER)[number]);
  if (index === -1) return "medium";
  return LADDER[Math.min(index + 1, LADDER.length - 1)];
}

/**
 * Spawn one `pi --mode rpc` research child with the cognoscere argv/env.
 * Its argv comes from buildCognoscereArgs and its env has the hardcoded
 * paradocs read-only switches stripped before PI_COGNOSCERE_JOB is set.
 * @param options - Root, depth/capture, prompt, cwd, env and thinking.
 * @returns A live RPC child handle.
 */
export function spawnCognoscereClient(options: CognoscereSpawnOptions): CognoscereChild {
  const args = buildCognoscereArgs(
    options.root, options.depth, options.capture, options.systemPrompt,
    options.modelRef, options.thinking, options.session,
  );
  const invocation = getPiInvocation(args);
  const proc = spawn(invocation.command, invocation.args, {
    cwd: options.cwd, env: options.env, shell: false, stdio: ["pipe", "pipe", "pipe"],
  });
  let raw = "", stderr = "", buffer = "", exited = false, lastCode = 1;
  const events = new Set<(event: Record<string, unknown>) => void>();
  const exits = new Set<(info: RpcExitInfo) => void>();

  const emitExit = (code: number): void => {
    if (exited) return;
    exited = true; lastCode = code;
    for (const listener of exits) listener({ code });
    exits.clear();
  };
  const processLine = (line: string): void => {
    if (!line.trim()) return;
    raw += line + "\n";
    try {
      const event = JSON.parse(line) as Record<string, unknown>;
      for (const listener of events) listener(event);
    } catch {
      // Malformed line (killed process): keep it for the output tail.
    }
  };
  proc.stdout?.on("data", (data: Buffer) => {
    buffer += data.toString();
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) processLine(line);
  });
  proc.stderr?.on("data", (data: Buffer) => { stderr += data.toString(); });
  proc.on("error", (error) => { stderr += String((error as Error)?.message ?? error); emitExit(1); });
  proc.on("exit", (code, signal) => {
    if (buffer.trim()) processLine(buffer);
    emitExit(code ?? (signal ? 1 : 0));
  });
  proc.stdin?.on("error", () => {});

  const onExit = (listener: (info: RpcExitInfo) => void): (() => void) => {
    if (exited) { listener({ code: lastCode }); return () => {}; }
    exits.add(listener);
    return () => exits.delete(listener);
  };
  const kill = (): void => {
    try { proc.kill("SIGKILL"); } catch { /* already dead */ }
    setTimeout(() => emitExit(lastCode), 100);
  };

  return {
    prompt: (message, streamingBehavior) => {
      if (exited || !proc.stdin || proc.stdin.destroyed) return;
      const command = streamingBehavior
        ? { type: "prompt", message, streamingBehavior }
        : { type: "prompt", message };
      try { proc.stdin.write(JSON.stringify(command) + "\n"); } catch { /* stream closed */ }
    },
    kill,
    shutdown: async (graceMs = 2_000) => {
      if (exited) return;
      try { proc.stdin?.end(); } catch { /* stream closed */ }
      await new Promise<void>((resolve) => {
        const stop = onExit(() => { clearTimeout(timer); stop(); resolve(); });
        const timer = setTimeout(() => { stop(); kill(); resolve(); }, graceMs);
      });
    },
    onEvent: (listener) => { events.add(listener); return () => events.delete(listener); },
    onExit,
    rawStdout: () => raw,
    stderrText: () => stderr,
  };
}

/** Build the failure text for a child that produced no usable report (tail always included). */
function failureText(
  finalText: string, stdout: string, stderr: string, timedOut: boolean, timeoutMs: number,
  headline = "cognoscere child ended without a parseable JSON report block.",
): string {
  const parts: string[] = [];
  if (timedOut) parts.push(`cognoscere child timed out after ${timeoutMs}ms`);
  parts.push(headline);
  parts.push(finalText ? `--- final assistant text ---\n${finalText}` : "(no assistant output captured)");
  const tail = stdout.trim().slice(-2_000);
  if (tail) parts.push(`--- child output tail ---\n${tail}`);
  if (stderr.trim()) parts.push(`--- child stderr ---\n${stderr.trim()}`);
  return parts.join("\n\n");
}

/** Headline for a report that parsed but carried no distilled context. */
const EMPTY_CONTEXT_HEADLINE = "cognoscere child returned a report with an empty context.";

/**
 * Whether a parsed report carries a distilled context worth returning.
 *
 * A report whose `context` is blank has no answer in it: the caller would
 * receive citations and gaps with nothing to cite, which is how invented
 * facts with borrowed citekeys happened before this guard.
 *
 * @param report - Parsed report, when one was found.
 * @returns True when the report has a non-empty context.
 */
function hasUsableContext(report: CognoscereReport | undefined): report is CognoscereReport {
  return report !== undefined && report.context.trim().length > 0;
}

/**
 * Run one spawned attempt: soft wrap-up steer at 70%, hard kill at 100%.
 *
 * A parsed report wins even when it arrives after the wrap-up steer, but it
 * must carry a non-empty context: a context-less report is a failed attempt,
 * so the retry and its escalated thinking still apply to it.
 */
async function runCognoscereAttempt(
  spawnChild: CognoscereSpawn, options: CognoscereSpawnOptions,
  timeoutMs: number, signal?: AbortSignal,
): Promise<AttemptResult> {
  const client = spawnChild(options);
  let timedOut = false;
  let settle: () => void = () => {};
  const done = new Promise<void>((resolve) => { settle = resolve; });
  const unsubEvents = client.onEvent((event) => {
    // An rpc child stays alive after its run ends, so a settled agent_end is
    // the end-of-run signal: settle even without a report. A retry-pending
    // agent_end (willRetry: true) is ignored and the attempt keeps listening.
    if (event.type === "agent_end" && event.willRetry === false) { settle(); return; }
    if (hasUsableContext(parseCognoscereReport(lastAssistantText(client.rawStdout())))) settle();
  });
  const unsubExit = client.onExit(() => settle());
  const wrapUp = timeoutMs > 0
    ? setTimeout(
      () => client.prompt(COGNOSCERE_WRAP_UP_STEER_MESSAGE, "steer"),
      Math.floor(timeoutMs * SOFT_DEADLINE_RATIO),
    )
    : undefined;
  const hardKill = timeoutMs > 0
    ? setTimeout(() => { timedOut = true; client.kill(); }, timeoutMs)
    : undefined;
  const onAbort = (): void => { timedOut = true; client.kill(); };
  if (signal) {
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
  }

  if (!signal?.aborted) client.prompt(options.task);
  await done;
  if (wrapUp) clearTimeout(wrapUp);
  if (hardKill) clearTimeout(hardKill);
  signal?.removeEventListener("abort", onAbort);
  unsubEvents(); unsubExit();

  const stdout = client.rawStdout();
  const finalText = lastAssistantText(stdout);
  const report = parseCognoscereReport(finalText);
  await client.shutdown(2_000);
  const keptText = finalText.slice(0, MAX_FINAL_TEXT_CHARS);
  if (hasUsableContext(report)) return { report, error: "", timedOut, finalText: keptText };
  const headline = report === undefined ? undefined : EMPTY_CONTEXT_HEADLINE;
  return {
    error: failureText(finalText, stdout, client.stderrText(), timedOut, timeoutMs, headline),
    timedOut, finalText: keptText,
  };
}

/**
 * Run one research job with at most two child spawns.
 *
 * The first attempt runs at the resolved thinking level. A report-less
 * attempt is retried once one rung higher (medium→high→max); the second
 * failure returns that attempt's failure text and no third child is spawned.
 *
 * @param options - Prompt, task, depth/capture, env, timeout and spawn seam.
 * @returns Rendered context on success, or the failure text.
 */
export async function runCognoscereJob(options: CognoscereJobOptions): Promise<CognoscereJobResult> {
  const depth = options.depth ?? "standard";
  const capture = effectiveCapture(depth, options.capture ?? "none");
  const envInput = { ...process.env, ...options.env };
  const timeoutMs = getCognoscereTimeoutMs(envInput, options.timeoutMs);
  const jobId = options.jobId ?? "cognoscere";
  const env = buildCognoscereEnv(envInput, jobId);
  const root = options.root ?? resolveParadocsRoot(envInput, options.readSettings ?? (() => undefined));
  let thinking = resolveChildThinking("researcher", options.thinking, envInput);
  const emit = (kind: CognoscereMilestone["kind"], attempt: number, message: string): void => {
    options.onMilestone?.({ kind, attempt, thinking, message });
  };

  if (!root) {
    emit("failed", 0, "paradocs package not found");
    return {
      ok: false,
      error: "cognoscere cannot run: the paradocs package is not installed or not discoverable " +
        "(install paradocs or set PI_PARADOCS_DIR).",
      attempts: 0, thinking, depth, capture,
    };
  }

  const spawnChild = options.spawn ?? spawnCognoscereClient;
  let lastError = "", lastTimedOut = false, lastFinalText = "";
  for (let attempt = 1; attempt <= COGNOSCERE_MAX_ATTEMPTS; attempt += 1) {
    emit("spawn", attempt, `cognoscere spawned (${depth}, capture ${capture}, thinking ${thinking})`);
    const result = await runCognoscereAttempt(spawnChild, {
      root, depth, capture, systemPrompt: options.systemPrompt, task: options.task,
      cwd: options.cwd, env, jobId, thinking,
      ...(options.modelRef ? { modelRef: options.modelRef } : {}),
    }, timeoutMs, options.signal);
    if (result.report) {
      emit("complete", attempt, "cognoscere completed with a parseable report");
      return {
        ok: true, context: renderCognoscereContext(result.report), report: result.report,
        attempts: attempt, thinking, depth, capture,
        ...(result.timedOut ? { timedOut: true } : {}),
      };
    }
    lastError = result.error; lastTimedOut = result.timedOut; lastFinalText = result.finalText;
    if (attempt < COGNOSCERE_MAX_ATTEMPTS) {
      thinking = escalateThinking(thinking);
      emit("retry", attempt, `cognoscere retry after a report-less child (thinking ${thinking})`);
    }
  }

  emit("failed", COGNOSCERE_MAX_ATTEMPTS, "cognoscere failed twice; no further spawn");
  return {
    ok: false, error: lastError, attempts: COGNOSCERE_MAX_ATTEMPTS, thinking, depth, capture,
    missingReport: true, finalText: lastFinalText, ...(lastTimedOut ? { timedOut: true } : {}),
  };
}

/** Alias for the cognoscere tool wiring. */
export const runCognoscere = runCognoscereJob;
