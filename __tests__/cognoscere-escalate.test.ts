import { describe, it } from "vitest";
import assert from "node:assert/strict";
import {
  escalationDepth,
  needsDepthEscalation,
} from "../extensions/cognoscere-escalate.ts";
import type { CognoscereDepth } from "../extensions/cognoscere-args.ts";
import type { CognoscereJobResult } from "../extensions/cognoscere-runner.ts";
import type { CognoscereReport } from "../extensions/cognoscere-report.ts";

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
