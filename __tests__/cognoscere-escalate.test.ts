import { describe, it } from "vitest";
import assert from "node:assert/strict";
import {
  decideEscalation,
  escalationDepth,
  escalationMilestone,
  needsDepthEscalation,
  restoredCapture,
  runWithEscalation,
  type EscalationInput,
} from "../extensions/cognoscere-escalate.ts";
import type { CognoscereDepth, CognoscereCapture } from "../extensions/cognoscere-args.ts";
import type {
  CognoscereJobOptions,
  CognoscereJobResult,
  CognoscereMilestone,
} from "../extensions/cognoscere-runner.ts";
import type { CognoscereReport } from "../extensions/cognoscere-report.ts";
import type { CognoscereRuntimeConfig, CognoscereTracker } from "../extensions/cognoscere-tool.ts";

/** Build a job result with the given ok/depth and citations. */
function job(
  ok: boolean,
  depth: CognoscereDepth,
  citations = 1,
  kbHits = 1,
  confidence: "low" | "medium" | "high" = "high",
): CognoscereJobResult {
  const report: CognoscereReport = {
    context: "ctx",
    citations: Array.from({ length: citations }, (_, i) => ({ citekey: `k${i}` })),
    kbHits: Array.from({ length: kbHits }, (_, i) => ({ path: `kb${i}.md` })),
    webSources: [],
    notesStaged: [],
    ingested: [],
    gaps: [],
    confidence,
    capture: "none",
  };
  return {
    ok,
    depth,
    capture: "none",
    attempts: 1,
    thinking: "medium",
    report,
  };
}

describe("needsDepthEscalation", () => {
  it("escalates a quick job that succeeded with no citations", () => {
    assert.equal(needsDepthEscalation(job(true, "quick", 0)), true);
  });

  it("escalates a failed quick job", () => {
    assert.equal(needsDepthEscalation(job(false, "quick")), true);
  });

  it("escalates a quick job with low confidence even when cited", () => {
    assert.equal(needsDepthEscalation(job(true, "quick", 2, 2, "low")), true);
  });

  it("escalates a quick job with no knowledge-base hits", () => {
    assert.equal(needsDepthEscalation(job(true, "quick", 1, 0)), true);
  });

  it("does not escalate a cited, confident quick job", () => {
    assert.equal(needsDepthEscalation(job(true, "quick", 1, 1, "high")), false);
  });

  it("never escalates standard or deep jobs without citations", () => {
    assert.equal(needsDepthEscalation(job(true, "standard", 0)), false);
    assert.equal(needsDepthEscalation(job(true, "deep", 0)), false);
  });
});

describe("escalationDepth", () => {
  it("maps quick to standard", () => {
    assert.equal(escalationDepth("quick"), "standard");
  });

  it("keeps standard and deep unchanged", () => {
    assert.equal(escalationDepth("standard"), "standard");
    assert.equal(escalationDepth("deep"), "deep");
  });
});

/** Build a runtime config with the capture ceiling under test. */
function config(maxCapture: CognoscereCapture, autoEscalate = true): CognoscereRuntimeConfig & { autoEscalate?: boolean } {
  return {
    enabled: true,
    defaultDepth: "standard",
    thinking: "medium",
    timeoutMs: 180_000,
    maxCallsPerPhase: 5,
    maxConcurrency: 3,
    allowIngest: maxCapture === "ingest",
    maxCapture,
    autoEscalate,
  };
}

/** Build tracker state with the given phase call count and live children. */
function tracker(calls = 0, children: string[] = []): CognoscereTracker {
  return {
    phase: "discussing",
    config: { maxCallsPerPhase: 5, maxConcurrency: 3 },
    calls: { discussing: calls },
    children: children.map((id, i) => ({
      id,
      phase: "discussing",
      question: `q${i}`,
      capture: "none" as CognoscereCapture,
    })),
  };
}

/** Assemble escalation input with sensible defaults. */
function escalation(overrides: Partial<EscalationInput> = {}): EscalationInput {
  return {
    result: job(true, "quick", 0),
    requestedCapture: "ingest",
    config: config("ingest"),
    tracker: tracker(),
    currentChildId: "c1",
    ...overrides,
  };
}

describe("escalationMilestone", () => {
  it("builds an escalate milestone naming the quick and standard depths", () => {
    const milestone = escalationMilestone({
      attempt: 2,
      thinking: "high",
      from: "quick",
      to: "standard",
    });
    assert.equal(milestone.kind, "escalate");
    assert.match(milestone.message, /quick/);
    assert.match(milestone.message, /standard/);
  });

  it("passes the attempt number and thinking level through unchanged", () => {
    const milestone = escalationMilestone({
      attempt: 3,
      thinking: "max",
      from: "quick",
      to: "standard",
    });
    assert.equal(milestone.attempt, 3);
    assert.equal(milestone.thinking, "max");
  });

  it("is assignable to the runner's CognoscereMilestone union", () => {
    const publish = (milestone: CognoscereMilestone): string => milestone.kind;
    assert.equal(
      publish(escalationMilestone({ attempt: 1, thinking: "medium", from: "quick", to: "standard" })),
      "escalate",
    );
  });
});

describe("restoredCapture", () => {
  it("returns a capture inside the ceiling unchanged", () => {
    assert.equal(restoredCapture("ingest", "none"), "none");
    assert.equal(restoredCapture("ingest", "stage"), "stage");
    assert.equal(restoredCapture("ingest", "ingest"), "ingest");
  });

  it("degrades ingest to stage when the ceiling is stage", () => {
    assert.equal(restoredCapture("stage", "ingest"), "stage");
    assert.equal(restoredCapture("stage", "stage"), "stage");
  });

  it("degrades stage and ingest to none when the ceiling is none", () => {
    assert.equal(restoredCapture("none", "stage"), "none");
    assert.equal(restoredCapture("none", "ingest"), "none");
  });
});

describe("decideEscalation", () => {
  it("plans standard depth with the restored capture", () => {
    const decision = decideEscalation(escalation());
    assert.equal(decision.escalate, true);
    assert.equal(decision.depth, "standard");
    assert.equal(decision.capture, "ingest");
  });

  it("restores the requested capture under the configured ceiling", () => {
    const decision = decideEscalation(
      escalation({ requestedCapture: "ingest", config: config("stage") }),
    );
    assert.equal(decision.escalate, true);
    assert.equal(decision.capture, "stage");
  });

  it("degrades the capture to none when another research child is live", () => {
    const decision = decideEscalation(escalation({ tracker: tracker(0, ["c1", "c2"]) }));
    assert.equal(decision.escalate, true);
    assert.equal(decision.depth, "standard");
    assert.equal(decision.capture, "none");
  });

  it("keeps the restored capture when only the current child is live", () => {
    const decision = decideEscalation(escalation({ tracker: tracker(0, ["c1"]) }));
    assert.equal(decision.capture, "ingest");
  });

  it("refuses with a reason naming autoEscalate when it is disabled", () => {
    const decision = decideEscalation(escalation({ config: config("ingest", false) }));
    assert.equal(decision.escalate, false);
    assert.match(decision.reason, /autoEscalate/);
  });

  it("refuses with a reason naming the per-phase call cap when it is spent", () => {
    const decision = decideEscalation(escalation({ tracker: tracker(5) }));
    assert.equal(decision.escalate, false);
    assert.match(decision.reason, /per-phase call cap/);
  });

  it("escalates while the phase still has a call slot", () => {
    const decision = decideEscalation(escalation({ tracker: tracker(4) }));
    assert.equal(decision.escalate, true);
  });
});

/** Build the shared job options for a runWithEscalation test. */
function jobOptions(): Omit<CognoscereJobOptions, "depth" | "capture"> {
  return { systemPrompt: "you research", task: "what is pi", cwd: "/tmp" };
}

describe("runWithEscalation", () => {
  it("returns the quick context with a warning note when the escalated job comes back without context", async () => {
    const quick = job(true, "quick", 0);
    quick.context = "quick answer";
    const empty = job(true, "standard", 2);
    empty.report!.context = "";
    const run = async (options: CognoscereJobOptions): Promise<CognoscereJobResult> =>
      options.depth === "quick" ? quick : empty;
    const outcome = await runWithEscalation({
      jobOptions: jobOptions(),
      depth: "quick",
      capture: "none",
      requestedCapture: "ingest",
      config: config("ingest"),
      tracker: tracker(),
      currentChildId: "c1",
      run,
    });

    assert.equal(outcome.result, quick);
    assert.equal(outcome.result.context, "quick answer");
    assert.equal(outcome.escalated, undefined);
    assert.match(outcome.note ?? "", /failed/);
  });

  it("removes the child it registered from the tracker when the escalated job throws, and returns the quick context with a warning note", async () => {
    const quick = job(true, "quick", 0);
    quick.context = "quick answer";
    const state = tracker();
    const run = async (options: CognoscereJobOptions): Promise<CognoscereJobResult> => {
      if (options.depth === "quick") return quick;
      assert.equal(state.children.length, 1);
      throw new Error("escalated job exploded");
    };
    const outcome = await runWithEscalation({
      jobOptions: jobOptions(),
      depth: "quick",
      capture: "none",
      requestedCapture: "ingest",
      config: config("ingest"),
      tracker: state,
      currentChildId: "c1",
      run,
    });

    assert.equal(state.children.length, 0);
    assert.equal(outcome.result, quick);
    assert.equal(outcome.result.context, "quick answer");
    assert.equal(outcome.escalated, undefined);
    assert.match(outcome.note ?? "", /failed/);
  });

  it("runs a second job at depth standard when the quick result needs escalation", async () => {
    const runs: CognoscereJobOptions[] = [];
    const run = async (options: CognoscereJobOptions): Promise<CognoscereJobResult> => {
      runs.push(options);
      return options.depth === "quick" ? job(true, "quick", 0) : job(true, "standard", 2);
    };
    const outcome = await runWithEscalation({
      jobOptions: jobOptions(),
      depth: "quick",
      capture: "none",
      requestedCapture: "ingest",
      config: config("ingest"),
      tracker: tracker(),
      currentChildId: "c1",
      run,
    });

    assert.equal(runs.length, 2);
    assert.equal(runs[0]?.depth, "quick");
    assert.equal(runs[1]?.depth, "standard");
    assert.equal(runs[1]?.capture, "ingest");
    assert.equal(outcome.result.depth, "standard");
    assert.deepEqual(outcome.escalated, { depth: "standard", capture: "ingest" });
  });

  it("returns the escalated context with a note naming the escalation from quick to standard", async () => {
    const run = async (options: CognoscereJobOptions): Promise<CognoscereJobResult> =>
      options.depth === "quick" ? job(true, "quick", 0) : job(true, "standard", 2);
    const outcome = await runWithEscalation({
      jobOptions: jobOptions(),
      depth: "quick",
      capture: "none",
      requestedCapture: "ingest",
      config: config("ingest"),
      tracker: tracker(),
      currentChildId: "c1",
      run,
    });

    assert.equal(outcome.result.ok, true);
    assert.match(outcome.note ?? "", /escalated from quick to standard/);
  });

  it("increments the per-phase call count and emits exactly one escalate milestone", async () => {
    const milestones: CognoscereMilestone[] = [];
    const run = async (options: CognoscereJobOptions): Promise<CognoscereJobResult> =>
      options.depth === "quick" ? job(true, "quick", 0) : job(true, "standard", 2);
    const state = tracker();
    await runWithEscalation({
      jobOptions: jobOptions(),
      depth: "quick",
      capture: "none",
      requestedCapture: "ingest",
      config: config("ingest"),
      tracker: state,
      currentChildId: "c1",
      run,
      onMilestone: (milestone) => milestones.push(milestone),
    });

    assert.equal(state.calls.discussing, 1);
    assert.equal(milestones.length, 1);
    assert.equal(milestones[0]?.kind, "escalate");
  });

  it("runs a single job and returns the quick context unchanged when no escalation is needed", async () => {
    const runs: CognoscereJobOptions[] = [];
    const milestones: CognoscereMilestone[] = [];
    const run = async (options: CognoscereJobOptions): Promise<CognoscereJobResult> => {
      runs.push(options);
      return job(true, "quick", 2, 2, "high");
    };
    const outcome = await runWithEscalation({
      jobOptions: jobOptions(),
      depth: "quick",
      capture: "none",
      requestedCapture: "ingest",
      config: config("ingest"),
      tracker: tracker(),
      currentChildId: "c1",
      run,
      onMilestone: (milestone) => milestones.push(milestone),
    });

    assert.equal(runs.length, 1);
    assert.equal(outcome.result.depth, "quick");
    assert.equal(outcome.note, undefined);
    assert.equal(outcome.escalated, undefined);
    assert.equal(milestones.length, 0);
  });

  it("runs a single job and returns the quick context with a warning note naming the skip reason when escalation is refused", async () => {
    const runs: CognoscereJobOptions[] = [];
    const milestones: CognoscereMilestone[] = [];
    const run = async (options: CognoscereJobOptions): Promise<CognoscereJobResult> => {
      runs.push(options);
      return job(true, "quick", 0);
    };
    const outcome = await runWithEscalation({
      jobOptions: jobOptions(),
      depth: "quick",
      capture: "none",
      requestedCapture: "ingest",
      config: config("ingest", false),
      tracker: tracker(),
      currentChildId: "c1",
      run,
      onMilestone: (milestone) => milestones.push(milestone),
    });

    assert.equal(runs.length, 1);
    assert.equal(outcome.result.depth, "quick");
    assert.equal(outcome.escalated, undefined);
    assert.match(outcome.note ?? "", /escalation skipped/);
    assert.match(outcome.note ?? "", /autoEscalate/);
    assert.equal(milestones.length, 0);
  });
});
