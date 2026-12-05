import { describe, it } from "vitest";
import assert from "node:assert/strict";
import { buildCognoscereArgs } from "../extensions/cognoscere-args.ts";
import {
  loadCognoscerePrompt,
  quickDepthHint,
  QUICK_DEPTH_HINT,
  resolveCognoscereModelRef,
} from "../extensions/cognoscere-call.ts";
import type { CognoscereJobResult } from "../extensions/cognoscere-runner.ts";

/** Build a job result with the given ok/depth and citation count. */
function job(
  ok: boolean,
  depth: "quick" | "standard" | "deep",
  citations = 0,
): CognoscereJobResult {
  return {
    ok,
    depth,
    capture: "none",
    attempts: 1,
    thinking: "medium",
    report: {
      context: "ctx",
      citations: Array.from({ length: citations }, (_, i) => ({ citekey: `k${i}` })),
      kbHits: [],
      webSources: [],
      notesStaged: [],
      ingested: [],
      gaps: [],
      confidence: "medium",
      capture: "none",
    },
  };
}

describe("resolveCognoscereModelRef", () => {
  it("prefers the configured model over the session ref", () => {
    assert.equal(
      resolveCognoscereModelRef("anthropic/claude-opus-4", "openai/gpt-5"),
      "anthropic/claude-opus-4",
    );
  });

  it("falls back to the session ref and then undefined", () => {
    assert.equal(resolveCognoscereModelRef(undefined, "openai/gpt-5"), "openai/gpt-5");
    assert.equal(resolveCognoscereModelRef(undefined, undefined), undefined);
  });
});

describe("quickDepthHint", () => {
  it("names depth standard for a failed quick job", () => {
    const hint = quickDepthHint(job(false, "quick"));
    assert.equal(hint, QUICK_DEPTH_HINT);
    assert.match(hint ?? "", /standard/);
  });

  it("names depth standard for a successful quick job with zero citations", () => {
    const hint = quickDepthHint(job(true, "quick", 0));
    assert.equal(hint, QUICK_DEPTH_HINT);
    assert.match(hint ?? "", /standard/);
  });

  it("returns undefined with at least one citation", () => {
    assert.equal(quickDepthHint(job(true, "quick", 1)), undefined);
  });

  it("returns undefined for standard and deep jobs", () => {
    assert.equal(quickDepthHint(job(false, "standard")), undefined);
    assert.equal(quickDepthHint(job(true, "standard", 0)), undefined);
    assert.equal(quickDepthHint(job(false, "deep")), undefined);
    assert.equal(quickDepthHint(job(true, "deep", 0)), undefined);
  });
});

describe("loadCognoscerePrompt", () => {
  it("loads the child prompt with its report schema", async () => {
    const prompt = await loadCognoscerePrompt();
    assert.ok(prompt.includes("## Trailing Report Block"));
    assert.match(prompt, /\|\s*`context`\s*\|\s*string\s*\|/);
  });

  it("emits exactly one append-system-prompt flag carrying the prompt", async () => {
    const prompt = await loadCognoscerePrompt();
    const args = buildCognoscereArgs("/opt/paradocs", "standard", "none", prompt);
    const flags = args.filter((arg) => arg === "--append-system-prompt");
    assert.equal(flags.length, 1);
    const index = args.indexOf("--append-system-prompt");
    assert.equal(args[index + 1], prompt);
  });
});
