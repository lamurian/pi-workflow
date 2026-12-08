import { describe, it } from "vitest";
import assert from "node:assert/strict";
import {
  COGNOSCERE_DEFAULTS,
  clampCognoscereCapture,
  cognoscereFailureResult,
  cognoscereGateReason,
  decideCognoscereCall,
  resolveCognoscereConfig,
  type CognoscereTracker,
} from "../extensions/cognoscere-tool.ts";

/** Build a tracker for one phase with no spawns and no live children. */
function tracker(overrides: Partial<CognoscereTracker> = {}): CognoscereTracker {
  return {
    phase: "discussing",
    config: { maxCallsPerPhase: 5, maxConcurrency: 3 },
    calls: {},
    children: [],
    ...overrides,
  };
}

describe("cognoscereGateReason", () => {
  it("blocks idle and implementing with a reason naming /discuss", () => {
    for (const phase of ["idle", "implementing"] as const) {
      const reason = cognoscereGateReason(phase);
      assert.equal(typeof reason, "string", `${phase} must be blocked`);
      assert.match(reason ?? "", /\/discuss/);
    }
  });

  it("allows discussing and finalizing", () => {
    assert.equal(cognoscereGateReason("discussing"), undefined);
    assert.equal(cognoscereGateReason("finalizing"), undefined);
  });
});

describe("decideCognoscereCall", () => {
  it("spawns for a new question", () => {
    const decision = decideCognoscereCall(tracker(), "How do KV caches work?");
    assert.equal(decision.action, "spawn");
    assert.equal(decision.capture, "none", "capture defaults to read-only none");
  });

  it("steers a repeated question with a live child in the same phase", () => {
    const decision = decideCognoscereCall(
      tracker({
        children: [
          { id: "cognoscere-discussing-1", phase: "discussing", question: "How do KV caches work?", capture: "none" },
        ],
      }),
      "  how do   KV caches work?  ",
    );
    assert.equal(decision.action, "steer");
    assert.equal(decision.childId, "cognoscere-discussing-1");
  });

  it("caps at the per-phase call cap", () => {
    const decision = decideCognoscereCall(
      tracker({ calls: { discussing: 3 }, config: { maxCallsPerPhase: 3, maxConcurrency: 3 } }),
      "fresh question",
    );
    assert.equal(decision.action, "capped");
    assert.match(decision.reason, /cap/);
  });

  it("serialises writing children and only runs capture none children in parallel", () => {
    const running = tracker({
      children: [{ id: "child-1", phase: "discussing", question: "other", capture: "none" }],
    });
    assert.equal(decideCognoscereCall(running, "new question", { capture: "ingest" }).action, "capped");

    const writing = tracker({
      children: [{ id: "child-1", phase: "discussing", question: "other", capture: "ingest" }],
    });
    assert.equal(decideCognoscereCall(writing, "new question").action, "capped");

    const saturated = tracker({
      config: { maxCallsPerPhase: 5, maxConcurrency: 1 },
      children: [{ id: "child-1", phase: "discussing", question: "other", capture: "none" }],
    });
    assert.equal(decideCognoscereCall(saturated, "new question").action, "capped");
  });
});

describe("cognoscereFailureResult", () => {
  it("returns an error result carrying the job facts and the child text", () => {
    const result = cognoscereFailureResult({
      ok: false,
      error: "cognoscere child ended without a parseable JSON report block.",
      attempts: 2,
      thinking: "high",
      depth: "standard",
      capture: "stage",
      missingReport: true,
      finalText: "the child said this instead",
    });

    assert.equal(result.isError, true);
    assert.equal(result.content[0].text, "cognoscere child ended without a parseable JSON report block.");
    assert.equal(result.details.attempts, 2);
    assert.equal(result.details.thinking, "high");
    assert.equal(result.details.depth, "standard");
    assert.equal(result.details.capture, "stage");
    assert.equal(result.details.missingReport, true);
    assert.equal(result.details.finalText, "the child said this instead");
  });
});

describe("cognoscereFailureResult quick-depth failure", () => {
  it("returns the plain error text for a quick-depth failure", () => {
    const result = cognoscereFailureResult({
      ok: false,
      error: "cognoscere child ended without a parseable JSON report block.",
      attempts: 2,
      thinking: "medium",
      depth: "quick",
      capture: "none",
      missingReport: true,
    });
    assert.equal(
      result.content[0].text,
      "cognoscere child ended without a parseable JSON report block.",
    );
  });

  it("leaves a standard-depth failure text unchanged", () => {
    const result = cognoscereFailureResult({
      ok: false,
      error: "boom",
      attempts: 2,
      thinking: "medium",
      depth: "standard",
      capture: "none",
    });
    assert.equal(result.content[0].text, "boom");
  });
});

describe("resolveCognoscereConfig", () => {
  it("applies the documented defaults", () => {
    const config = resolveCognoscereConfig();
    assert.deepEqual(config, {
      enabled: true,
      defaultDepth: "standard",
      thinking: "medium",
      timeoutMs: 180_000,
      maxCallsPerPhase: 5,
      maxConcurrency: 3,
      allowIngest: true,
      autoEscalate: true,
      maxCapture: "ingest",
    });
    assert.deepEqual(COGNOSCERE_DEFAULTS, {
      enabled: true,
      defaultDepth: "standard",
      thinking: "medium",
      timeoutMs: 180_000,
      maxCallsPerPhase: 5,
      maxConcurrency: 3,
      allowIngest: true,
      autoEscalate: true,
    });
  });

  it("honours an explicit autoEscalate false", () => {
    const config = resolveCognoscereConfig({ cognoscere: { autoEscalate: false } });
    assert.equal(config.autoEscalate, false);
    assert.equal(resolveCognoscereConfig().autoEscalate, true);
  });

  it("honours workflow.json overrides", () => {
    const config = resolveCognoscereConfig({
      cognoscere: {
        enabled: false,
        defaultDepth: "deep",
        thinking: "high",
        timeoutMs: 240_000,
        maxCallsPerPhase: 2,
        maxConcurrency: 1,
      },
    });
    assert.equal(config.enabled, false);
    assert.equal(config.defaultDepth, "deep");
    assert.equal(config.thinking, "high");
    assert.equal(config.timeoutMs, 240_000);
    assert.equal(config.maxCallsPerPhase, 2);
    assert.equal(config.maxConcurrency, 1);
  });

  it("reads and trims cognoscere.model, omitting it when unset", () => {
    const config = resolveCognoscereConfig({ cognoscere: { model: " anthropic/claude-sonnet-4 " } });
    assert.equal(config.model, "anthropic/claude-sonnet-4");
    assert.equal("model" in resolveCognoscereConfig(), false, "no model key when unset");
  });

  it("clamps allowIngest false to capture stage", () => {
    const config = resolveCognoscereConfig({ cognoscere: { allowIngest: false } });
    assert.equal(config.allowIngest, false);
    assert.equal(config.maxCapture, "stage");
    assert.equal(
      clampCognoscereCapture(config, "deep", "ingest"),
      "stage",
      "an ingest request degrades to stage",
    );
  });

  it("keeps an ingest request at standard depth, clamped to the ceiling", () => {
    const config = resolveCognoscereConfig();
    assert.equal(
      clampCognoscereCapture(config, "standard", "ingest"),
      "ingest",
      "an ingest request survives at standard depth under an ingest ceiling",
    );
    const staged = resolveCognoscereConfig({ cognoscere: { allowIngest: false } });
    assert.equal(
      clampCognoscereCapture(staged, "standard", "ingest"),
      "stage",
      "the configured ceiling clamps the requested ingest capture",
    );
  });
});
