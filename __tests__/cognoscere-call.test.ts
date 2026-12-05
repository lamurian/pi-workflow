import { describe, it } from "vitest";
import assert from "node:assert/strict";
import { buildCognoscereArgs } from "../extensions/cognoscere-args.ts";
import { loadCognoscerePrompt } from "../extensions/cognoscere-call.ts";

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
