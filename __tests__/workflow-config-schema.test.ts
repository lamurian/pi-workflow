import { describe, it } from "vitest";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { validateWorkflowConfig } from "../extensions/workflow-config-schema.ts";

describe("validateWorkflowConfig", () => {
  it("accepts argv and object test entries", () => {
    const errs = validateWorkflowConfig({
      implement: {
        tests: {
          scoped: [["npx", "vitest"], { argv: ["go", "test"], scope: "packages", cwd: "svc" }],
          full: [["npm", "test"], { argv: ["make", "test"], cwd: "." }],
        },
      },
    });
    assert.deepEqual(errs, []);
  });

  it("rejects bad test entry shapes naming the JSON path", () => {
    const errs = validateWorkflowConfig({
      implement: { tests: { scoped: ["npm test", { argv: [] }], full: [{ argv: ["x"], scope: "files" }] } },
    });
    assert.ok(errs.some((e) => e.startsWith("implement.tests.scoped[0]")));
    assert.ok(errs.some((e) => e.startsWith("implement.tests.scoped[1].argv")));
    assert.ok(errs.some((e) => e.startsWith("implement.tests.full[0].scope")));
  });

  it("accepts commands as argv maps and rejects shell strings", () => {
    assert.deepEqual(validateWorkflowConfig({ implement: { commands: { lint: ["npm", "run", "lint"] } } }), []);
    const errs = validateWorkflowConfig({ implement: { commands: { lint: "npm run lint", fmt: [] } } });
    assert.ok(errs.some((e) => e.startsWith("implement.commands.lint")));
    assert.ok(errs.some((e) => e.startsWith("implement.commands.fmt")));
  });

  it("accepts finalize limits only as positive integers", () => {
    assert.deepEqual(
      validateWorkflowConfig({
        finalize: { maxPathsPerTask: 5, maxAssertionsPerTask: 3, maxManualAssertions: 1, maxTaskBytes: 4000 },
      }),
      [],
    );
    const errs = validateWorkflowConfig({
      finalize: { maxPathsPerTask: 0, maxAssertionsPerTask: 1.5, maxManualAssertions: "2", maxTaskBytes: -1 },
    });
    for (const k of ["maxPathsPerTask", "maxAssertionsPerTask", "maxManualAssertions", "maxTaskBytes"]) {
      assert.ok(errs.some((e) => e.startsWith(`finalize.${k}`)), k);
    }
  });

  it("validates timeouts block", () => {
    assert.deepEqual(validateWorkflowConfig({ timeouts: { commitMs: 1, suiteMs: 2, implementMs: 3 } }), []);
    assert.deepEqual(validateWorkflowConfig({ timeouts: { suiteMs: 5 } }), []);
    for (const bad of [0, -1, 1.5, "9"]) {
      const errs = validateWorkflowConfig({ timeouts: { commitMs: bad } });
      assert.ok(errs.some((e) => e.startsWith("timeouts.commitMs")), String(bad));
    }
  });

  it("accepts a complete cognoscere block", () => {
    assert.deepEqual(
      validateWorkflowConfig({
        cognoscere: {
          enabled: true,
          defaultDepth: "standard",
          thinking: "high",
          timeoutMs: 300000,
          maxCallsPerPhase: 6,
          maxConcurrency: 3,
          allowIngest: true,
          autoEscalate: true,
        },
      }),
      [],
    );
  });

  it("accepts autoEscalate only as a boolean", () => {
    for (const value of [true, false]) {
      assert.deepEqual(validateWorkflowConfig({ cognoscere: { autoEscalate: value } }), [], String(value));
    }
    for (const bad of ["yes", 1, null]) {
      const errs = validateWorkflowConfig({ cognoscere: { autoEscalate: bad } });
      assert.ok(
        errs.some((e) => e.startsWith("cognoscere.autoEscalate")),
        `${JSON.stringify(bad)} must be rejected`,
      );
    }
  });

  it("rejects non-boolean cognoscere.enabled and unknown thinking level", () => {
    const errs = validateWorkflowConfig({ cognoscere: { enabled: "yes", thinking: "max" } });
    assert.ok(errs.some((e) => e.startsWith("cognoscere.enabled")), errs.join("; "));
    assert.ok(errs.some((e) => e.startsWith("cognoscere.thinking")), errs.join("; "));
  });

  it("rejects non-positive timeoutMs and maxConcurrency above 3", () => {
    const errs = validateWorkflowConfig({ cognoscere: { timeoutMs: 0, maxConcurrency: 4 } });
    assert.ok(errs.some((e) => e.startsWith("cognoscere.timeoutMs")), errs.join("; "));
    assert.ok(errs.some((e) => e.startsWith("cognoscere.maxConcurrency")), errs.join("; "));
  });

  it("accepts cognoscere.model only as a non-empty string", () => {
    assert.deepEqual(validateWorkflowConfig({ cognoscere: { model: "anthropic/claude-sonnet-4" } }), []);
    for (const bad of [42, "", "   "]) {
      const errs = validateWorkflowConfig({ cognoscere: { model: bad } });
      assert.ok(
        errs.some((e) => e.startsWith("cognoscere.model")),
        `${JSON.stringify(bad)} must be rejected`,
      );
    }
  });

  it("keeps paths.ts at or below 300 lines", () => {
    const src = fs.readFileSync(path.join(__dirname, "..", "extensions", "paths.ts"), "utf-8");
    assert.ok(src.split("\n").length <= 300);
  });
});
