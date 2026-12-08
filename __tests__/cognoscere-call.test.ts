import { describe, it } from "vitest";
import assert from "node:assert/strict";
import { buildCognoscereArgs } from "../extensions/cognoscere-args.ts";
import {
  escalationSkippedHint,
  loadCognoscerePrompt,
  resolveCognoscereModelRef,
} from "../extensions/cognoscere-call.ts";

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

describe("escalationSkippedHint", () => {
  it("names cognoscere.autoEscalate for the disabled reason", () => {
    assert.match(escalationSkippedHint("disabled"), /cognoscere\.autoEscalate/);
  });

  it("names the per-phase call cap for the capped reason", () => {
    assert.match(escalationSkippedHint("capped"), /per-phase.*call cap/i);
  });

  it("carries no instruction to re-run the question at another depth", () => {
    for (const reason of ["disabled", "capped"] as const) {
      const hint = escalationSkippedHint(reason);
      assert.doesNotMatch(hint, /re-?run/i);
      assert.doesNotMatch(hint, /standard/i);
    }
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
