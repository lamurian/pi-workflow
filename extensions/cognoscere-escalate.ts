import { runCognoscereJob } from "./cognoscere-runner.ts";
import type { CognoscereCapture, CognoscereDepth } from "./cognoscere-args.ts";
import type {
  CognoscereJobOptions,
  CognoscereJobResult,
  CognoscereMilestone,
} from "./cognoscere-runner.ts";
import type {
  CognoscereLiveChild,
  CognoscereRuntimeConfig,
  CognoscereTracker,
} from "./cognoscere-tool.ts";

/** Inputs required to build an escalation milestone. */
export interface EscalationMilestoneInput {
  /** Attempt number the milestone belongs to. */
  attempt: number;
  /** Thinking level used by the escalated run. */
  thinking: string;
  /** Depth the quick run started from. */
  from: CognoscereDepth;
  /** Depth the escalated run uses. */
  to: CognoscereDepth;
}

/**
 * Build the milestone announced when cognoscere escalates its depth.
 *
 * @param input - Attempt, thinking level, and the from/to depths.
 * @returns A milestone of kind "escalate" naming both depths.
 */
export function escalationMilestone(input: EscalationMilestoneInput): CognoscereMilestone {
  return {
    kind: "escalate",
    attempt: input.attempt,
    thinking: input.thinking,
    message: `cognoscere escalated from ${input.from} to ${input.to} after a knowledge-base miss`,
  };
}

/** Capture levels ordered from least to most permissive. */
const RANKED_CAPTURES: readonly CognoscereCapture[] = ["none", "stage", "ingest"];

/** Runtime config with the optional auto-escalation switch resolved at runtime. */
export type EscalationConfig = CognoscereRuntimeConfig & { autoEscalate?: boolean };

/** Inputs the escalation decision needs. */
export interface EscalationInput {
  /** Outcome of the completed research job. */
  result: CognoscereJobResult;
  /** Capture the caller originally asked for. */
  requestedCapture: CognoscereCapture;
  /** Resolved runtime config, including the capture ceiling. */
  config: EscalationConfig;
  /** Per-phase spawn bookkeeping and live children. */
  tracker: CognoscereTracker;
  /** Id of the child whose result is being judged, when it is still tracked. */
  currentChildId?: string;
}

/** Planned outcome of the escalation check. */
export interface EscalationDecision {
  /** Whether to re-run the job at greater depth. */
  escalate: boolean;
  /** Depth the re-run would use. */
  depth: CognoscereDepth;
  /** Capture the re-run would be granted. */
  capture: CognoscereCapture;
  /** Human-readable justification, always present. */
  reason: string;
}

/**
 * Restore a requested capture under the configured ceiling.
 *
 * The ceiling wins: `ingest` degrades to `stage` when the ceiling is `stage`,
 * and `stage` degrades to `none` when the ceiling is `none`.
 *
 * @param maxCapture - Highest capture the config allows.
 * @param requested - Capture the caller asked for.
 * @returns The requested capture clamped to the ceiling.
 */
export function restoredCapture(
  maxCapture: CognoscereCapture,
  requested: CognoscereCapture,
): CognoscereCapture {
  const ceiling = RANKED_CAPTURES.indexOf(maxCapture);
  const wanted = RANKED_CAPTURES.indexOf(requested);
  if (ceiling < 0) return "none";
  if (wanted <= ceiling) return RANKED_CAPTURES[Math.max(0, wanted)];
  return RANKED_CAPTURES[ceiling];
}

/**
 * Plan the automatic depth escalation for a completed research job.
 *
 * Refuses when `cognoscere.autoEscalate` is false or the phase call cap is
 * spent. Otherwise plans a re-run at {@link escalationDepth}, with the
 * caller's capture restored under the configured ceiling and degraded to
 * `none` while another research child is live.
 *
 * @param input - The result, request, config, tracker and current child id.
 * @returns The escalation plan with an always-present reason.
 */
export function decideEscalation(input: EscalationInput): EscalationDecision {
  const { result, requestedCapture, config, tracker, currentChildId } = input;
  const capture = restoredCapture(config.maxCapture, requestedCapture);

  if (config.autoEscalate === false) {
    return {
      escalate: false,
      depth: result.depth,
      capture,
      reason: "cognoscere.autoEscalate is disabled, keeping the quick answer as-is",
    };
  }

  const calls = tracker.calls[tracker.phase] ?? 0;
  const cap = config.maxCallsPerPhase;
  if (calls >= cap) {
    return {
      escalate: false,
      depth: result.depth,
      capture,
      reason: `per-phase call cap reached (maxCallsPerPhase ${cap}, ${calls} used), keeping the quick answer as-is`,
    };
  }

  const otherLiveChild = tracker.children.some((child) => child.id !== currentChildId);
  const plannedCapture: CognoscereCapture = otherLiveChild ? "none" : capture;
  const depth = escalationDepth(result.depth);
  const childNote = otherLiveChild
    ? `; capture degraded to none because another research child is live`
    : `; capture ${plannedCapture}`;

  return {
    escalate: true,
    depth,
    capture: plannedCapture,
    reason: `quick result needs a re-run at ${depth} depth${childNote}`,
  };
}

/**
 * Decide whether a research job's result warrants a re-run at greater depth.
 *
 * Only quick jobs escalate, and only when the quick run failed, produced no
 * citations, found no knowledge-base hits, or reported low confidence.
 *
 * @param result - The outcome of the completed research job.
 * @returns True when the quick result should be re-run at standard depth.
 */
export function needsDepthEscalation(result: CognoscereJobResult): boolean {
  if (result.depth !== "quick") return false;
  if (!result.ok) return true;
  const report = result.report;
  if (!report) return true;
  return report.citations.length === 0
    || report.kbHits.length === 0
    || report.confidence === "low";
}

/**
 * Resolve the depth to escalate to, never exceeding standard.
 *
 * @param depth - The caller's requested depth.
 * @returns "standard" for a quick request, otherwise the unchanged depth.
 */
export function escalationDepth(depth: CognoscereDepth): CognoscereDepth {
  return depth === "quick" ? "standard" : depth;
}

/** Injectable research runner used by the escalation wrapper. */
export type CognoscereJobRun = (
  options: CognoscereJobOptions,
) => Promise<CognoscereJobResult>;

/** Inputs required to run one job with optional automatic escalation. */
export interface RunWithEscalationInput {
  /** Job options shared by the first and the escalated run. */
  jobOptions: Omit<CognoscereJobOptions, "depth" | "capture">;
  /** Depth the caller requested for the first run. */
  depth: CognoscereDepth;
  /** Capture the first run is granted. */
  capture: CognoscereCapture;
  /** Capture the caller originally asked for, restored on escalation. */
  requestedCapture: CognoscereCapture;
  /** Resolved runtime config, including the capture ceiling. */
  config: EscalationConfig;
  /** Per-phase spawn bookkeeping and live children. */
  tracker: CognoscereTracker;
  /** Id of the child whose result is being judged, when it is still tracked. */
  currentChildId?: string;
  /** Research runner seam; production uses {@link runCognoscereJob}. */
  run?: CognoscereJobRun;
  /** Sink for the escalation milestone. */
  onMilestone?: (milestone: CognoscereMilestone) => void;
}

/** Live child entry carrying the depth the escalation wrapper registered. */
interface EscalatedLiveChild extends CognoscereLiveChild {
  /** Depth the child is currently researching at. */
  depth: CognoscereDepth;
}

/**
 * Whether an escalated result carries a usable answer.
 *
 * A run that reports success but returns no distilled context has nothing the
 * caller could cite, so it counts as a failed escalation.
 *
 * @param result - Outcome of the escalated run.
 * @returns True when the run succeeded and carried a non-empty context.
 */
function hasEscalatedContext(result: CognoscereJobResult): boolean {
  if (!result.ok) return false;
  const context = result.context ?? result.report?.context ?? "";
  return context.trim().length > 0;
}

/** Outcome of a job run that may have escalated once. */
export interface RunWithEscalationResult {
  /** Escalated result when the re-run succeeded, otherwise the quick result. */
  result: CognoscereJobResult;
  /** Caller-facing markdown note describing the escalation outcome. */
  note?: string;
  /** Depth and capture the successful escalated run used. */
  escalated?: { depth: CognoscereDepth; capture: CognoscereCapture };
}

/**
 * Run a research job once, and re-run it at greater depth when the quick
 * result needs an escalation the policy allows.
 *
 * The first run uses the requested depth/capture. When the result warrants
 * escalation and {@link decideEscalation} agrees, the per-phase call count is
 * incremented, one escalate milestone is emitted, and the same job options run
 * at the planned depth/capture. A failed escalated run leaves the caller with
 * the quick result and an honest note; a successful one is returned instead.
 *
 * @param input - Job options, request, policy inputs, and optional seams.
 * @returns The winning result plus a note and the escalated shape when applied.
 */
export async function runWithEscalation(
  input: RunWithEscalationInput,
): Promise<RunWithEscalationResult> {
  const run = input.run ?? runCognoscereJob;
  const registeredChildId = input.currentChildId;
  const alreadyTracked = registeredChildId !== undefined
    && input.tracker.children.some((child) => child.id === registeredChildId);

  if (registeredChildId !== undefined && !alreadyTracked) {
    const child: EscalatedLiveChild = {
      id: registeredChildId,
      phase: input.tracker.phase,
      question: input.jobOptions.task,
      capture: input.capture,
      depth: input.depth,
    };
    input.tracker.children.push(child);
  }

  try {
    const quick = await run({
      ...input.jobOptions,
      depth: input.depth,
      capture: input.capture,
    });

    if (!needsDepthEscalation(quick)) return { result: quick };

    const decision = decideEscalation({
      result: quick,
      requestedCapture: input.requestedCapture,
      config: input.config,
      tracker: input.tracker,
      ...(input.currentChildId ? { currentChildId: input.currentChildId } : {}),
    });
    if (!decision.escalate) {
      return { result: quick, note: `> [escalation skipped: ${decision.reason}]` };
    }

    input.tracker.calls[input.tracker.phase] =
      (input.tracker.calls[input.tracker.phase] ?? 0) + 1;
    input.onMilestone?.(escalationMilestone({
      attempt: quick.attempts + 1,
      thinking: input.config.thinking,
      from: quick.depth,
      to: decision.depth,
    }));

    if (registeredChildId !== undefined) {
      const child = input.tracker.children.find((entry) => entry.id === registeredChildId);
      if (child) {
        child.capture = decision.capture;
        (child as EscalatedLiveChild).depth = decision.depth;
      }
    }

    let escalated: CognoscereJobResult;
    try {
      escalated = await run({
        ...input.jobOptions,
        depth: decision.depth,
        capture: decision.capture,
      });
    } catch {
      return {
        result: quick,
        note: `> [escalated from ${quick.depth} to ${decision.depth} failed: keeping the ${quick.depth} answer]`,
      };
    }
    if (!hasEscalatedContext(escalated)) {
      return {
        result: quick,
        note: `> [escalated from ${quick.depth} to ${decision.depth} failed: keeping the ${quick.depth} answer]`,
      };
    }

    return {
      result: escalated,
      note: `> [escalated from ${quick.depth} to ${decision.depth}: the knowledge base had no answer, re-researched with web and citations]`,
      escalated: { depth: decision.depth, capture: decision.capture },
    };
  } finally {
    if (registeredChildId !== undefined && !alreadyTracked) {
      input.tracker.children = input.tracker.children.filter(
        (child) => child.id !== registeredChildId,
      );
    }
  }
}
