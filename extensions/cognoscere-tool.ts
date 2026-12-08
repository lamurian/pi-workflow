// Policy layer for the `cognoscere` tool: resolve the workflow.json
// `cognoscere` block over the documented defaults, gate the tool to the
// discussing/finalizing phases, decide spawn/steer/capped per phase, and wire
// the tool so spawning, progress and the returned context stay here while the
// spawn mechanics live in cognoscere-runner.ts.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { effectiveCapture, resolveParadocsRoot, type CognoscereCapture, type CognoscereDepth } from "./cognoscere-args.ts";
import { loadCognoscerePrompt, resolveCognoscereModelRef } from "./cognoscere-call.ts";
import { restoredCapture, runWithEscalation } from "./cognoscere-escalate.ts";
import {
  DEFAULT_COGNOSCERE_TIMEOUT_MS,
  type CognoscereJobResult,
  type CognoscereMilestone,
} from "./cognoscere-runner.ts";
import { COGNOSCERE_DEPTHS, COGNOSCERE_THINKING_LEVELS } from "./workflow-config-schema.ts";
import { loadWorkflowConfig } from "./paths.ts";
import { loadState, type WorkflowPhase } from "./state.ts";
import { formatModelRef } from "./process-utils.ts";

/** UI status key the cognoscere progress line owns. */
export const COGNOSCERE_STATUS_KEY = "cognoscere";

/** Hard ceiling on parallel read-only research children. */
export const COGNOSCERE_MAX_CONCURRENCY = 3;

/** Documented defaults applied when workflow.json sets nothing. */
export const COGNOSCERE_DEFAULTS = {
  enabled: true,
  defaultDepth: "standard",
  thinking: "medium",
  timeoutMs: DEFAULT_COGNOSCERE_TIMEOUT_MS,
  maxCallsPerPhase: 5,
  maxConcurrency: 3,
  allowIngest: true,
  autoEscalate: true,
} as const;

/** Resolved run shape: every default filled in, capture ceiling clamped. */
export interface CognoscereRuntimeConfig {
  /** Whether the tool may spawn at all. */
  enabled: boolean;
  /** Depth used when the call names none. */
  defaultDepth: CognoscereDepth;
  /** Thinking level handed to the research child. */
  thinking: string;
  /** Child timeout budget in milliseconds. */
  timeoutMs: number;
  /** Per-phase spawn cap. */
  maxCallsPerPhase: number;
  /** Parallel read-only (capture none) child cap, at most three. */
  maxConcurrency: number;
  /** Whether the child may ingest staged notes into the knowledge base. */
  allowIngest: boolean;
  /** Whether a deficient quick job is re-run once at standard depth. */
  autoEscalate: boolean;
  /** Highest capture the child may ever be granted. */
  maxCapture: CognoscereCapture;
  /** Canonical `provider/id` model for the child; absent means the parent's model. */
  model?: string;
}

/** One live research child tracked for the concurrency decision. */
export interface CognoscereLiveChild {
  /** Stable id of the running child. */
  id: string;
  /** Phase the child was spawned in. */
  phase: string;
  /** The question the child is researching. */
  question: string;
  /** Capture the child was granted. */
  capture: CognoscereCapture;
}

/** Mutable bookkeeping the tool keeps across calls. */
export interface CognoscereTracker {
  /** Current workflow phase. */
  phase: string;
  /** Concurrency limits from the resolved config. */
  config: Pick<CognoscereRuntimeConfig, "maxCallsPerPhase" | "maxConcurrency">;
  /** Spawn count keyed by phase. */
  calls: Record<string, number>;
  /** Live children, in spawn order. */
  children: CognoscereLiveChild[];
}

/** Optional per-call request; capture defaults to read-only `none`. */
export interface CognoscereCallRequest {
  /** Requested depth (defaults to the configured default depth). */
  depth?: CognoscereDepth;
  /** Requested capture (defaults to `none`). */
  capture?: CognoscereCapture;
}

/** Outcome of the spawn/steer/capped decision. */
export interface CognoscereDecision {
  /** What the tool should do next. */
  action: "spawn" | "steer" | "capped";
  /** The capture the call would use. */
  capture: CognoscereCapture;
  /** Live child to steer, when `action` is `steer`. */
  childId?: string;
  /** Human-readable justification, always present. */
  reason: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asPositiveInt(value: unknown, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  const rounded = Math.trunc(value);
  return rounded > 0 ? rounded : fallback;
}

function asDepth(value: unknown, fallback: CognoscereDepth): CognoscereDepth {
  return typeof value === "string" && (COGNOSCERE_DEPTHS as readonly string[]).includes(value)
    ? (value as CognoscereDepth)
    : fallback;
}

function asThinking(value: unknown, fallback: string): string {
  return typeof value === "string" && (COGNOSCERE_THINKING_LEVELS as readonly string[]).includes(value)
    ? value
    : fallback;
}

/**
 * Merge the `cognoscere` block of workflow.json over the documented defaults.
 *
 * Accepts either the whole workflow config (`{ cognoscere: {...} }`), the bare
 * cognoscere block, or nothing. Invalid values fall back to their default.
 * `allowIngest: false` clamps the reachable capture to `stage`, so a request
 * for `ingest` degrades instead of writing to the knowledge base.
 *
 * @param raw - Parsed workflow.json content or its cognoscere block.
 * @returns The resolved config with every field filled in.
 */
export function resolveCognoscereConfig(raw?: unknown): CognoscereRuntimeConfig {
  const outer = isRecord(raw) ? raw : {};
  const block = isRecord(outer.cognoscere) ? outer.cognoscere : outer;

  const enabled = typeof block.enabled === "boolean" ? block.enabled : COGNOSCERE_DEFAULTS.enabled;
  const allowIngest =
    typeof block.allowIngest === "boolean" ? block.allowIngest : COGNOSCERE_DEFAULTS.allowIngest;
  const autoEscalate =
    typeof block.autoEscalate === "boolean" ? block.autoEscalate : COGNOSCERE_DEFAULTS.autoEscalate;
  const maxConcurrency = Math.min(
    asPositiveInt(block.maxConcurrency, COGNOSCERE_DEFAULTS.maxConcurrency),
    COGNOSCERE_MAX_CONCURRENCY,
  );

  const model = typeof block.model === "string" ? block.model.trim() : "";

  return {
    enabled,
    allowIngest,
    autoEscalate,
    defaultDepth: asDepth(block.defaultDepth, COGNOSCERE_DEFAULTS.defaultDepth),
    thinking: asThinking(block.thinking, COGNOSCERE_DEFAULTS.thinking),
    timeoutMs: asPositiveInt(block.timeoutMs, COGNOSCERE_DEFAULTS.timeoutMs),
    maxCallsPerPhase: asPositiveInt(block.maxCallsPerPhase, COGNOSCERE_DEFAULTS.maxCallsPerPhase),
    maxConcurrency,
    maxCapture: allowIngest ? "ingest" : "stage",
    ...(model !== "" ? { model } : {}),
  };
}

/**
 * Clamp a requested capture to what the config and depth allow.
 *
 * `quick` depth is KB-only, so it always degrades to `none`; the remaining
 * capture is clamped to the configured ceiling by {@link restoredCapture}, so
 * the ceiling order lives in one place.
 *
 * @param config    - Resolved config carrying the capture ceiling.
 * @param depth     - Requested depth.
 * @param requested - Requested capture.
 * @returns The capture actually granted.
 */
export function clampCognoscereCapture(
  config: CognoscereRuntimeConfig,
  depth: CognoscereDepth,
  requested: CognoscereCapture,
): CognoscereCapture {
  return restoredCapture(config.maxCapture, effectiveCapture(depth, requested));
}

/**
 * Refuse cognoscere outside the research phases.
 *
 * Available during `discussing` and `finalizing` only.
 *
 * @param phase - Current workflow phase (undefined means idle).
 * @returns The blocking reason naming /discuss outside those phases, otherwise undefined.
 */
export function cognoscereGateReason(phase: WorkflowPhase | string | undefined): string | undefined {
  if (phase === "discussing" || phase === "finalizing") return undefined;
  return (
    "cognoscere is only available during /discuss and /finalize: " +
    `research runs while the project tree is read-only (current phase: ${phase ?? "idle"}).`
  );
}

function normalizeQuestion(question: string): string {
  return question.trim().replace(/\s+/g, " ").toLowerCase();
}

/**
 * Decide whether a cognoscere call spawns, steers or is capped.
 *
 * A repeated question with a live child in the same phase steers that child.
 * Otherwise the per-phase call cap, the writing-child rule (only `capture:
 * none` children run in parallel; any writing child runs alone) and the
 * maxConcurrency cap are checked before a spawn is allowed.
 *
 * @param tracker - Phase, limits, spawn counters and live children.
 * @param question - The research question of the pending call.
 * @param request - Optional depth/capture of the pending call.
 * @returns The decision, its capture and its justification.
 */
export function decideCognoscereCall(
  tracker: CognoscereTracker,
  question: string,
  request: CognoscereCallRequest = {},
): CognoscereDecision {
  const capture = request.capture ?? "none";
  const key = normalizeQuestion(question);
  const live = tracker.children;

  const repeat = live.find(
    (child) => child.phase === tracker.phase && normalizeQuestion(child.question) === key,
  );
  if (repeat) {
    return {
      action: "steer",
      capture: repeat.capture,
      childId: repeat.id,
      reason: `cognoscere ${repeat.id} is already researching this question; steering it instead of spawning`,
    };
  }

  const used = tracker.calls[tracker.phase] ?? 0;
  if (used >= tracker.config.maxCallsPerPhase) {
    return {
      action: "capped",
      capture,
      reason:
        `cognoscere call cap reached for the ${tracker.phase} phase ` +
        `(${used}/${tracker.config.maxCallsPerPhase}); use what the earlier jobs returned`,
    };
  }

  if (capture !== "none" && live.length > 0) {
    return {
      action: "capped",
      capture,
      reason: `capture ${capture} writes to the knowledge base and must run alone; ${live.length} child(ren) still running`,
    };
  }

  if (live.some((child) => child.capture !== "none")) {
    return {
      action: "capped",
      capture,
      reason: "a knowledge-base writing child is running; only capture none children may run in parallel",
    };
  }

  if (live.length >= tracker.config.maxConcurrency) {
    return {
      action: "capped",
      capture,
      reason: `maxConcurrency ${tracker.config.maxConcurrency} reached; ${live.length} read-only child(ren) running`,
    };
  }

  return {
    action: "spawn",
    capture,
    reason: `cognoscere may spawn (${used + 1}/${tracker.config.maxCallsPerPhase} calls in ${tracker.phase})`,
  };
}

/**
 * Format one runner milestone as a single progress line.
 * @param milestone - Milestone emitted by the research runner.
 * @returns The progress text surfaced to the user.
 */
export function formatCognoscereMilestone(milestone: CognoscereMilestone): string {
  return `cognoscere[${milestone.kind}] ${milestone.message}`;
}

function readPiSettings(): unknown {
  const path = join(getAgentDir(), "settings.json");
  try {
    return { path, data: JSON.parse(readFileSync(path, "utf-8")) as unknown };
  } catch {
    return undefined;
  }
}

function textResult(text: string, isError = false): {
  content: { type: "text"; text: string }[];
  details: Record<string, unknown>;
  isError?: boolean;
} {
  return {
    content: [{ type: "text", text }],
    details: {},
    ...(isError ? { isError: true } : {}),
  };
}

/** Tool result shape returned when a research job produced no usable context. */
export interface CognoscereFailureToolResult {
  content: { type: "text"; text: string }[];
  details: Record<string, unknown>;
  isError: true;
}

/**
 * Build the failure tool result for a research job that produced no context.
 *
 * Puts the job facts and the child's own last message into `details`, so a
 * log line shows what the child said instead of an empty `{}`.
 *
 * @param result - The failed (or context-less) research job result.
 * @returns An error tool result carrying the diagnostic details.
 */
export function cognoscereFailureResult(result: CognoscereJobResult): CognoscereFailureToolResult {
  const details: Record<string, unknown> = {
    attempts: result.attempts,
    thinking: result.thinking,
    depth: result.depth,
    capture: result.capture,
    timedOut: result.timedOut ?? false,
    missingReport: result.missingReport ?? false,
  };
  if (result.finalText !== undefined) details.finalText = result.finalText;
  const base = result.error ?? "cognoscere produced no context";
  return {
    content: [{ type: "text", text: base }],
    details,
    isError: true,
  };
}

/**
 * Register the `cognoscere` tool.
 *
 * Resolves the config from workflow.json, gates the phase, resolves the
 * paradocs root (no spawn, explicit missing-package message when absent),
 * then runs the research through {@link runWithEscalation}, mirrors its
 * milestones (including escalation) onto the cognoscere UI status key, and
 * returns the rendered context followed by any escalation note.
 *
 * @param pi - ExtensionAPI reference.
 */
export function registerCognoscereTool(pi: ExtensionAPI): void {
  const tracker: CognoscereTracker = {
    phase: "idle",
    config: {
      maxCallsPerPhase: COGNOSCERE_DEFAULTS.maxCallsPerPhase,
      maxConcurrency: COGNOSCERE_DEFAULTS.maxConcurrency,
    },
    calls: {},
    children: [],
  };

  pi.registerTool({
    name: "cognoscere",
    label: "Cognoscere",
    description:
      "Research a question in the knowledge base through a dedicated subagent. " +
      "Available during /discuss and /finalize only. Returns a distilled context " +
      "block with citations, staged notes, ingest commit, gaps and confidence.",
    parameters: Type.Object({
      question: Type.String({ description: "The research question to answer" }),
      depth: Type.Optional(
        Type.String({
          description:
            'Research depth: "quick", "standard" (default) or "deep". ' +
            "Quick is knowledge-base only and offline (no web tools); when the knowledge base " +
            "has no answer it escalates automatically to standard with web research and " +
            "citations. Do not re-run the same question yourself.",
        }),
      ),
      capture: Type.Optional(
        Type.String({ description: 'KB capture: "none" (default), "stage" or "ingest"' }),
      ),
    }),

    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const state = loadState(ctx);
      const phase = state?.phase ?? "idle";
      const gate = cognoscereGateReason(phase);
      if (gate) return textResult(gate, true);

      const config = resolveCognoscereConfig(await loadWorkflowConfig(ctx.cwd));
      if (!config.enabled) {
        return textResult(
          "cognoscere is disabled: set cognoscere.enabled to true in workflow.json to enable it.",
          true,
        );
      }

      const depth = asDepth(params.depth, config.defaultDepth);
      const requested = params.capture === "stage" || params.capture === "ingest" || params.capture === "none"
        ? params.capture
        : "none";
      const capture = clampCognoscereCapture(config, depth, requested);

      tracker.phase = phase;
      tracker.config = {
        maxCallsPerPhase: config.maxCallsPerPhase,
        maxConcurrency: config.maxConcurrency,
      };
      const decision = decideCognoscereCall(tracker, params.question, { depth, capture });
      if (decision.action !== "spawn") return textResult(decision.reason, true);

      const root = resolveParadocsRoot(process.env, readPiSettings);
      if (!root) {
        return textResult(
          "cognoscere cannot run: the paradocs package is not installed or not discoverable " +
            "(install paradocs or set PI_PARADOCS_DIR).",
          true,
        );
      }

      tracker.calls[phase] = (tracker.calls[phase] ?? 0) + 1;
      const childId = `cognoscere-${phase}-${tracker.calls[phase]}`;

      const setStatus = (text: string | undefined): void => {
        ctx.ui.setStatus(COGNOSCERE_STATUS_KEY, text);
      };
      setStatus(`✦ cognoscere ${childId}: researching (${depth}, capture ${capture})`);

      const modelRef = resolveCognoscereModelRef(config.model, formatModelRef(ctx.model));
      const handleMilestone = (milestone: CognoscereMilestone): void => {
        const line = formatCognoscereMilestone(milestone);
        setStatus(`✦ ${childId}: ${milestone.kind}`);
        ctx.ui.notify(line, milestone.kind === "failed" ? "warning" : "info");
      };

      try {
        const outcome = await runWithEscalation({
          jobOptions: {
            systemPrompt: await loadCognoscerePrompt(),
            task: params.question,
            cwd: ctx.cwd,
            root,
            thinking: config.thinking,
            timeoutMs: config.timeoutMs,
            jobId: childId,
            ...(modelRef ? { modelRef } : {}),
            ...(signal ? { signal } : {}),
            onMilestone: handleMilestone,
          },
          depth,
          capture,
          requestedCapture: requested,
          config,
          tracker,
          currentChildId: childId,
          onMilestone: handleMilestone,
        });

        const result = outcome.result;
        if (!result.ok || !result.context) {
          return cognoscereFailureResult(result);
        }
        return textResult(outcome.note ? `${result.context}\n\n${outcome.note}` : result.context);
      } finally {
        setStatus(undefined);
      }
    },
  });
}
