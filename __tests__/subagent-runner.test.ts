import { describe, it } from "vitest";
import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentConfig } from "../extensions/scout-runner.ts";

// ═══════════════════════════════════════════════════════════════════════════════
// createTimeoutSignal — combined timeout + parent signal
// ═══════════════════════════════════════════════════════════════════════════════

describe("createTimeoutSignal", () => {
  it("creates signal that aborts after timeout", async () => {
    const { createTimeoutSignal } = await import("../extensions/process-utils.ts");
    const { signal, clear } = createTimeoutSignal(10);

    // Before timeout: signal is not aborted
    assert.equal(signal.aborted, false, "signal should not be aborted before timeout");

    // Wait for timeout to fire
    await new Promise((r) => setTimeout(r, 20));

    assert.equal(signal.aborted, true, "signal should be aborted after timeout");
    clear(); // clean up
  });

  it("clear prevents the timeout from firing", async () => {
    const { createTimeoutSignal } = await import("../extensions/process-utils.ts");
    const { signal, clear } = createTimeoutSignal(10);

    clear(); // cancel before timeout
    await new Promise((r) => setTimeout(r, 20));

    assert.equal(signal.aborted, false, "signal should NOT be aborted after clear");
  });

  it("immediately aborts when parent signal is already aborted", async () => {
    const { createTimeoutSignal } = await import("../extensions/process-utils.ts");
    const parent = AbortSignal.abort();
    const { signal, clear } = createTimeoutSignal(10_000, parent);

    assert.equal(signal.aborted, true, "signal should be aborted when parent is already aborted");
    clear();
  });

  it("aborts when parent signal aborts before timeout", async () => {
    const { createTimeoutSignal } = await import("../extensions/process-utils.ts");
    const controller = new AbortController();
    const { signal, clear } = createTimeoutSignal(10_000, controller.signal);

    assert.equal(signal.aborted, false, "signal should not be aborted yet");

    controller.abort(new Error("cancelled"));
    assert.equal(signal.aborted, true, "signal should abort when parent aborts");
    clear();
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// buildScoutArgs — constructs argv for scout subprocess
// ═══════════════════════════════════════════════════════════════════════════════

describe("buildScoutArgs", () => {
  it("includes lean flags: --no-extensions --no-skills --no-context-files --offline", async () => {
    const { buildScoutArgs } = await import("../extensions/scout-runner.ts");

    const agent: AgentConfig = {
      name: "test-agent",
      description: "Test",
      tools: ["read", "grep"],
      systemPrompt: "Be a test",
      source: "embedded",
      filePath: "/fake/path.md",
    };

    const args = buildScoutArgs(agent, "find auth code");

    assert.ok(args.includes("--no-extensions"), "should skip extension loading");
    assert.ok(args.includes("--no-skills"), "should skip skill discovery");
    assert.ok(args.includes("--no-context-files"), "should skip AGENTS.md loading");
    assert.ok(args.includes("--offline"), "should skip network ops");
  });

  it("passes --model <provider>/<id> when a model ref is given, and no --model without one", async () => {
    const { buildScoutArgs } = await import("../extensions/scout-runner.ts");

    const agent: AgentConfig = {
      name: "test-agent",
      description: "Test",
      tools: ["read", "grep"],
      systemPrompt: "Be a test",
      source: "embedded",
      filePath: "/fake/path.md",
    };

    const withModel = buildScoutArgs(agent, "find auth code", "anthropic/claude-sonnet-4-5");
    const idx = withModel.indexOf("--model");
    assert.notEqual(idx, -1, "--model must be present when a model ref is given");
    assert.equal(
      withModel[idx + 1],
      "anthropic/claude-sonnet-4-5",
      "the session model ref follows the flag",
    );

    const withoutModel = buildScoutArgs(agent, "find auth code");
    assert.ok(!withoutModel.includes("--model"), "an absent model must not add --model");
  });

  it("includes --thinking low by default (supersedes the --thinking minimal pin)", async () => {
    delete process.env.PI_SCOUT_THINKING;
    const { buildScoutArgs } = await import("../extensions/scout-runner.ts");

    const agent: AgentConfig = {
      name: "test-agent",
      description: "Test",
      tools: [],
      systemPrompt: "",
      source: "embedded",
      filePath: "/fake/path.md",
    };

    const args = buildScoutArgs(agent, "find auth code");

    const thinkingIdx = args.indexOf("--thinking");
    assert.notEqual(thinkingIdx, -1, "--thinking should be present");
    assert.equal(args[thinkingIdx + 1], "low", "default scout thinking level is low, not minimal");
  });

  it("honors PI_SCOUT_THINKING for the scout thinking level", async () => {
    process.env.PI_SCOUT_THINKING = "high";
    try {
      const { buildScoutArgs } = await import("../extensions/scout-runner.ts");
      const agent: AgentConfig = {
        name: "test-agent",
        description: "Test",
        tools: [],
        systemPrompt: "",
        source: "embedded",
        filePath: "/fake/path.md",
      };
      const args = buildScoutArgs(agent, "find auth code");
      const idx = args.indexOf("--thinking");
      assert.equal(args[idx + 1], "high");
    } finally {
      delete process.env.PI_SCOUT_THINKING;
    }
  });

  it("preserves required flags: --mode json -p --no-session", async () => {
    const { buildScoutArgs } = await import("../extensions/scout-runner.ts");

    const agent: AgentConfig = {
      name: "test-agent",
      description: "Test",
      tools: ["read", "grep"],
      systemPrompt: "Be a test",
      source: "embedded",
      filePath: "/fake/path.md",
    };

    const args = buildScoutArgs(agent, "find auth code");

    assert.ok(args.includes("--mode"), "should set json mode");
    assert.ok(args.includes("json"), "mode value should be json");
    assert.ok(args.includes("-p"), "should be non-interactive");
    assert.ok(args.includes("--no-session"), "should be ephemeral");
  });

  it("includes --tools when agent has tools defined", async () => {
    const { buildScoutArgs } = await import("../extensions/scout-runner.ts");

    const agent: AgentConfig = {
      name: "test-agent",
      description: "Test",
      tools: ["read", "grep", "find"],
      systemPrompt: "Be a test",
      source: "embedded",
      filePath: "/fake/path.md",
    };

    const args = buildScoutArgs(agent, "find auth code");

    const toolsIdx = args.indexOf("--tools");
    assert.notEqual(toolsIdx, -1, "--tools should be present");
    assert.equal(args[toolsIdx + 1], "read,grep,find", "tools should be comma-joined");
  });

  it("includes --append-system-prompt followed by the system prompt TEXT (not a file path)", async () => {
    const { buildScoutArgs } = await import("../extensions/scout-runner.ts");

    const agent: AgentConfig = {
      name: "test-agent",
      description: "Test",
      tools: [],
      systemPrompt: "You are a test agent.\n\n### Files Examined\n- list files here",
      source: "embedded",
      filePath: "/fake/path.md",
    };

    const args = buildScoutArgs(agent, "find auth code");

    const promptIdx = args.indexOf("--append-system-prompt");
    assert.notEqual(promptIdx, -1, "--append-system-prompt should be present");
    assert.equal(
      args[promptIdx + 1],
      agent.systemPrompt,
      "value must be the literal system prompt text — the CLI flag takes text, not a file path",
    );
  });

  it("appends the task as the final positional argument", async () => {
    const { buildScoutArgs } = await import("../extensions/scout-runner.ts");

    const agent: AgentConfig = {
      name: "test-agent",
      description: "Test",
      tools: [],
      systemPrompt: "",
      source: "embedded",
      filePath: "/fake/path.md",
    };

    const args = buildScoutArgs(agent, "find auth code");

    assert.equal(args[args.length - 1], "Task: find auth code");
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// getScoutTimeoutMs — per-scout timeout resolution
// ═══════════════════════════════════════════════════════════════════════════════

describe("getScoutTimeoutMs", () => {
  it("defaults to 120000 when no env var is set", async () => {
    const { getScoutTimeoutMs } = await import("../extensions/scout-runner.ts");
    assert.equal(getScoutTimeoutMs({}), 120_000, "default budget should be 120s");
  });

  it("honors PI_EXPLORE_TIMEOUT_MS when set", async () => {
    const { getScoutTimeoutMs } = await import("../extensions/scout-runner.ts");
    assert.equal(
      getScoutTimeoutMs({ PI_EXPLORE_TIMEOUT_MS: "30000" }),
      30_000,
      "env override should win",
    );
  });

  it("falls back to the default for invalid values", async () => {
    const { getScoutTimeoutMs } = await import("../extensions/scout-runner.ts");
    assert.equal(getScoutTimeoutMs({ PI_EXPLORE_TIMEOUT_MS: "abc" }), 120_000);
    assert.equal(getScoutTimeoutMs({ PI_EXPLORE_TIMEOUT_MS: "-5" }), 120_000);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// T8 — getImplementerTimeoutMs — dedicated implementer budget
// ═══════════════════════════════════════════════════════════════════════════════

describe("getImplementerTimeoutMs (T8)", () => {
  it("defaults to 600000 for every task kind", async () => {
    const { getImplementerTimeoutMs } = await import("../extensions/process-utils.ts");
    assert.equal(getImplementerTimeoutMs({}), 600_000);
  });

  it("honors PI_IMPLEMENT_TIMEOUT_MS when set", async () => {
    const { getImplementerTimeoutMs } = await import("../extensions/process-utils.ts");
    assert.equal(
      getImplementerTimeoutMs({ PI_IMPLEMENT_TIMEOUT_MS: "90000" }),
      90_000,
    );
  });

  it("env wins over configured; configured wins over default", async () => {
    const { getImplementerTimeoutMs } = await import("../extensions/process-utils.ts");
    assert.equal(getImplementerTimeoutMs({ PI_IMPLEMENT_TIMEOUT_MS: "90000" }, 1234), 90_000);
    assert.equal(getImplementerTimeoutMs({}, 1234), 1234);
    assert.equal(getImplementerTimeoutMs({ PI_IMPLEMENT_TIMEOUT_MS: "abc" }, 1234), 1234);
  });

  it("is independent of PI_EXPLORE_TIMEOUT_MS (T8)", async () => {
    const { getImplementerTimeoutMs } = await import("../extensions/process-utils.ts");
    assert.equal(
      getImplementerTimeoutMs({ PI_EXPLORE_TIMEOUT_MS: "1000" }),
      600_000,
      "the scout budget must not leak into implementer units",
    );
  });

  it("falls back to the default for invalid values", async () => {
    const { getImplementerTimeoutMs } = await import("../extensions/process-utils.ts");
    assert.equal(getImplementerTimeoutMs({ PI_IMPLEMENT_TIMEOUT_MS: "abc" }), 600_000);
    assert.equal(getImplementerTimeoutMs({ PI_IMPLEMENT_TIMEOUT_MS: "-1" }), 600_000);
    assert.equal(getImplementerTimeoutMs({ PI_IMPLEMENT_TIMEOUT_MS: "0" }), 600_000);
  });

  it("retry text says the 600 s default", async () => {
    const { buildRetryTask } = await import("../extensions/unit-task-text.ts");
    const { loadContent } = await import("../extensions/utils.ts");
    const task: import("../extensions/state.ts").TaskContract = {
      title: "T",
      instruction: "i",
      files: [],
      done: "d",
      behaviors: [
        {
          id: "T1",
          description: "x",
          expectedOutput: "y",
          kind: "test",
          status: "active",
        },
      ],
    };
    const retryText = buildRetryTask(
      task.behaviors[0]!,
      task,
      { summary: "s", timedOut: true },
      1,
    );
    assert.match(
      retryText,
      /PI_IMPLEMENT_TIMEOUT_MS, 600 s default/,
      "retry text names the 600 s default",
    );
    const prompt = await loadContent("unit-prompt.md");
    assert.match(prompt, /600 s default/, "unit prompt names the 600 s default");
    assert.doesNotMatch(prompt, /900 s/, "the stale 900 s default is gone");
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// T8 — unit-prompt.md contract
// ═══════════════════════════════════════════════════════════════════════════════

describe("content/unit-prompt.md contract (T8)", () => {
  it("states self-checks are recommended, the gate is the main process, failures return as instructions", async () => {
    const { loadContent } = await import("../extensions/utils.ts");
    const prompt = await loadContent("unit-prompt.md");
    assert.match(prompt, /recommended/i, "self-check test runs are recommended");
    assert.match(prompt, /main process/i, "the commit-hook gate is owned by the main process");
    assert.match(prompt, /return.*as instruction/i, "failures of any stage return as instructions");
    assert.match(prompt, /never commit|do NOT run `git commit`/i, "units must not commit");
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// runScoutSubprocess — integration against a real pi binary
// ═══════════════════════════════════════════════════════════════════════════════

/**
 * Live-LLM integration tests are opt-in. They spawn a real `pi` subprocess
 * and call a model, so they cannot finish inside the default unit-test
 * timeout and depend on network/auth. Enable with PI_RUN_INTEGRATION=1.
 */
const RUN_INTEGRATION = process.env.PI_RUN_INTEGRATION === "1";

describe("runScoutSubprocess integration (real pi)", () => {
  it(
    "extracts non-empty assistant text from a real pi subprocess",
    {
      skip:
        !RUN_INTEGRATION &&
        "integration test — set PI_RUN_INTEGRATION=1 to run against a live pi",
    },
    async () => {
      const { runScoutSubprocess } = await import("../extensions/scout-runner.ts");

      const agent: AgentConfig = {
        name: "scout",
        description: "Test",
        tools: [],
        systemPrompt: "Reply with only the single word OK and nothing else.",
        source: "embedded",
        filePath: "/fake/path.md",
      };

      // Under `node --test` getPiInvocation would spawn the test file itself;
      // force the real pi binary so the subprocess path is exercised end-to-end.
      const prev = process.env.PI_BIN;
      process.env.PI_BIN = "pi";
      try {
        const output = await runScoutSubprocess(
          agent,
          "Ignore this task",
          process.cwd(),
          undefined,
          30_000,
        );
        assert.ok(output.trim().length > 0, "expected non-empty assistant text");
      } finally {
        if (prev === undefined) delete process.env.PI_BIN;
        else process.env.PI_BIN = prev;
      }
    },
  );
});

// ═══════════════════════════════════════════════════════════════════════════════
// T1 — session model threading: formatModelRef + implementer argv
// ═══════════════════════════════════════════════════════════════════════════════

describe("formatModelRef", () => {
  it("formats a session model as the canonical provider/id reference", async () => {
    const { formatModelRef } = await import("../extensions/process-utils.ts");
    assert.equal(
      formatModelRef({ provider: "opencode-go", id: "mimo-v2.6-flash" }),
      "opencode-go/mimo-v2.6-flash",
    );
  });

  it("returns undefined for an absent model (callers then pass no --model)", async () => {
    const { formatModelRef } = await import("../extensions/process-utils.ts");
    assert.equal(formatModelRef(undefined), undefined);
    assert.equal(formatModelRef(null), undefined);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// resolveChildThinking — configurable child thinking level (B1)
// ═══════════════════════════════════════════════════════════════════════════════

describe("resolveChildThinking", () => {
  it("returns 'low' for both kinds when the env carries no thinking override", async () => {
    const { resolveChildThinking } = await import("../extensions/process-utils.ts");
    assert.equal(resolveChildThinking("implementer", undefined, {}), "low");
    assert.equal(resolveChildThinking("scout", undefined, {}), "low");
  });

  it("returns a valid env level per kind", async () => {
    const { resolveChildThinking } = await import("../extensions/process-utils.ts");
    assert.equal(
      resolveChildThinking("implementer", undefined, { PI_IMPLEMENTER_THINKING: "high" }),
      "high",
    );
    assert.equal(resolveChildThinking("scout", undefined, { PI_SCOUT_THINKING: "medium" }), "medium");
  });

  it("returns 'low' when the env level is invalid", async () => {
    const { resolveChildThinking } = await import("../extensions/process-utils.ts");
    assert.equal(
      resolveChildThinking("implementer", undefined, { PI_IMPLEMENTER_THINKING: "banana" }),
      "low",
    );
  });

  it("floors upward without downgrading the env base (T2)", async () => {
    const { resolveChildThinking } = await import("../extensions/process-utils.ts");
    assert.equal(resolveChildThinking("implementer", "medium", {}), "medium");
    assert.equal(
      resolveChildThinking("implementer", "medium", { PI_IMPLEMENTER_THINKING: "high" }),
      "high",
      "an env base above the floor must never be downgraded",
    );
    assert.equal(resolveChildThinking("implementer", undefined, {}), "low");
  });

  it("defaults researcher to medium and honours PI_COGNOSCERE_THINKING (T2)", async () => {
    const { resolveChildThinking } = await import("../extensions/process-utils.ts");
    assert.equal(resolveChildThinking("researcher", undefined, {}), "medium");
    assert.equal(
      resolveChildThinking("researcher", undefined, { PI_COGNOSCERE_THINKING: "high" }),
      "high",
      "PI_COGNOSCERE_THINKING overrides the researcher base",
    );
  });

  it("accepts max as a floor and returns max when the base is lower (T2)", async () => {
    const { resolveChildThinking } = await import("../extensions/process-utils.ts");
    assert.equal(resolveChildThinking("implementer", "max", {}), "max");
    assert.equal(resolveChildThinking("researcher", "max", {}), "max");
  });

  it("implementer honours a max floor without changing its base (T2)", async () => {
    const { resolveChildThinking } = await import("../extensions/process-utils.ts");
    assert.equal(resolveChildThinking("implementer", "max", {}), "max");
    assert.equal(
      resolveChildThinking("implementer", undefined, {}),
      "low",
      "the implementer base stays low when no floor is given",
    );
  });
});

describe("buildImplementerArgs model threading (T1)", () => {
  const SYSTEM = "You are an implementation unit.";

  it("passes --model immediately followed by the provider/id ref when a model ref is given", async () => {
    const { buildImplementerArgs } = await import("../extensions/implementer-report.ts");
    const args = buildImplementerArgs(SYSTEM, undefined, "opencode-go/mimo-v2.6-flash");
    const idx = args.indexOf("--model");
    assert.notEqual(idx, -1, "--model must be present when a model ref is given");
    assert.equal(args[idx + 1], "opencode-go/mimo-v2.6-flash", "the ref follows the flag");
  });

  it("contains no --model token when no model ref is given", async () => {
    const { buildImplementerArgs } = await import("../extensions/implementer-report.ts");
    const args = buildImplementerArgs(SYSTEM);
    assert.ok(!args.includes("--model"), "an absent model must not add --model");
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// T5 — implementer subprocess argv builder and report parser
// ═══════════════════════════════════════════════════════════════════════════════

describe("buildImplementerArgs (rpc transport)", () => {
  const SYSTEM = "You are an implementation unit.";
  const TASK = "Implement behavior T3: add retry backoff.";

  it("includes the lean flag set in rpc mode", async () => {
    delete process.env.PI_IMPLEMENTER_THINKING;
    const { buildImplementerArgs } = await import("../extensions/implementer-report.ts");
    const args = buildImplementerArgs(SYSTEM);

    assert.ok(args.includes("--mode") && args[args.indexOf("--mode") + 1] === "rpc");
    assert.ok(!args.includes("-p"), "rpc mode is long-lived; the one-shot -p flag is gone");
    assert.ok(args.includes("--no-session"));
    assert.ok(args.includes("--no-extensions"));
    assert.ok(args.includes("--no-skills"));
    assert.ok(args.includes("--offline"));
    const t = args.indexOf("--thinking");
    assert.notEqual(t, -1);
    assert.equal(args[t + 1], "low", "default implementer thinking level supersedes the old minimal pin");
  });

  it("emits an escalation floor as --thinking (T2)", async () => {
    delete process.env.PI_IMPLEMENTER_THINKING;
    const { buildImplementerArgs } = await import("../extensions/implementer-args.ts");
    const medium = buildImplementerArgs(SYSTEM, undefined, undefined, "medium");
    const mIdx = medium.indexOf("--thinking");
    assert.equal(medium[mIdx + 1], "medium", "a medium floor emits --thinking medium");
    const high = buildImplementerArgs(SYSTEM, undefined, undefined, "high");
    const hIdx = high.indexOf("--thinking");
    assert.equal(high[hIdx + 1], "high", "a high floor emits --thinking high");
  });

  it("honors PI_IMPLEMENTER_THINKING as the implementer thinking level", async () => {
    process.env.PI_IMPLEMENTER_THINKING = "high";
    try {
      const { buildImplementerArgs } = await import("../extensions/implementer-report.ts");
      const args = buildImplementerArgs(SYSTEM);
      const t = args.indexOf("--thinking");
      assert.equal(args[t + 1], "high");
    } finally {
      delete process.env.PI_IMPLEMENTER_THINKING;
    }
  });

  it("keeps buildImplementerArgs and contractGuardExtensionPath importable from implementer-report (re-export)", async () => {
    const mod = await import("../extensions/implementer-report.ts");
    assert.equal(typeof mod.buildImplementerArgs, "function");
    assert.equal(typeof mod.contractGuardExtensionPath, "function");
    const args = mod.buildImplementerArgs(SYSTEM);
    assert.ok(args.includes("--mode") && args[args.indexOf("--mode") + 1] === "rpc");
    assert.ok(args.includes("--offline"));
    const guardIdx = args.indexOf("-e");
    assert.notEqual(guardIdx, -1, "the contract-guard extension must load via -e");
    assert.equal(args[guardIdx + 1], mod.contractGuardExtensionPath());
  });

  it("restricts --tools to the bash-free coder set (T3)", async () => {
    delete process.env.PI_IMPLEMENTER_TOOLS;
    const { buildImplementerArgs } = await import("../extensions/implementer-report.ts");
    const args = buildImplementerArgs(SYSTEM);

    const idx = args.indexOf("--tools");
    assert.notEqual(idx, -1, "--tools should be present");
    assert.equal(args[idx + 1], "read,write,edit,grep,find,ls,delete_file");
    assert.doesNotMatch(args[idx + 1], /\bbash\b/, "units are shell-free (T3)");
    assert.doesNotMatch(
      args[idx + 1],
      /run_tests|mark_task_done|commit_changes|commit_amend/,
      "implementer must not receive workflow or commit tools",
    );
  });

  it("honors PI_IMPLEMENTER_TOOLS as a full override (T8)", async () => {
    process.env.PI_IMPLEMENTER_TOOLS = "read,write";
    try {
      const { buildImplementerArgs } = await import("../extensions/implementer-report.ts");
      const args = buildImplementerArgs(SYSTEM);
      const idx = args.indexOf("--tools");
      assert.equal(args[idx + 1], "read,write", "env override must replace the default list");
    } finally {
      delete process.env.PI_IMPLEMENTER_TOOLS;
    }
  });

  it("sources --append-system-prompt from content/unit-prompt.md", async () => {
    const { buildImplementerArgs } = await import("../extensions/implementer-report.ts");
    const { loadContent } = await import("../extensions/utils.ts");
    const unitPrompt = await loadContent("unit-prompt.md");

    const args = buildImplementerArgs(unitPrompt);

    const idx = args.indexOf("--append-system-prompt");
    assert.notEqual(idx, -1);
    assert.equal(args[idx + 1], unitPrompt, "must pass the literal unit prompt text");
  });

  it("passes no positional task prompt (the task travels over stdin)", async () => {
    const { buildImplementerArgs } = await import("../extensions/implementer-report.ts");
    const args = buildImplementerArgs(SYSTEM);
    assert.ok(!args.includes(TASK), "task text must not appear anywhere in argv");
    assert.equal(
      args[args.length - 1],
      SYSTEM,
      "argv ends with the appended system prompt, not a positional task",
    );
  });
});

describe("buildImplementerArgs test extension wiring (T3)", () => {
  const SYSTEM = "You are an implementation unit.";

  it("without testExtPath neither the extra -e flag nor the test tool appears", async () => {
    delete process.env.PI_IMPLEMENTER_TOOLS;
    const { buildImplementerArgs } = await import("../extensions/implementer-report.ts");
    const args = buildImplementerArgs(SYSTEM);
    assert.equal(args.filter((a) => a === "-e").length, 1, "only the contract-guard -e");
    const idx = args.indexOf("--tools");
    assert.equal(args[idx + 1], "read,write,edit,grep,find,ls,delete_file");
  });

  it("with testExtPath adds -e <abs> and appends test to the default tools", async () => {
    delete process.env.PI_IMPLEMENTER_TOOLS;
    const { buildImplementerArgs } = await import("../extensions/implementer-report.ts");
    const args = buildImplementerArgs(SYSTEM, "/abs/.pi/extensions/test.ts");
    const eIdx = args.lastIndexOf("-e");
    assert.notEqual(eIdx, -1);
    assert.equal(args[eIdx + 1], "/abs/.pi/extensions/test.ts", "the -e path is absolute");
    const idx = args.indexOf("--tools");
    assert.equal(args[idx + 1], "read,write,edit,grep,find,ls,delete_file,test");
  });

  it("appends test to a PI_IMPLEMENTER_TOOLS override that lacks it", async () => {
    process.env.PI_IMPLEMENTER_TOOLS = "read,write";
    try {
      const { buildImplementerArgs } = await import("../extensions/implementer-report.ts");
      const args = buildImplementerArgs(SYSTEM, "/abs/.pi/extensions/test.ts");
      const idx = args.indexOf("--tools");
      assert.equal(args[idx + 1], "read,write,test");
    } finally {
      delete process.env.PI_IMPLEMENTER_TOOLS;
    }
  });

  it("does not duplicate test when the override already lists it", async () => {
    process.env.PI_IMPLEMENTER_TOOLS = "read,write,test";
    try {
      const { buildImplementerArgs } = await import("../extensions/implementer-report.ts");
      const args = buildImplementerArgs(SYSTEM, "/abs/.pi/extensions/test.ts");
      const idx = args.indexOf("--tools");
      assert.equal(args[idx + 1], "read,write,test", "no second test entry");
    } finally {
      delete process.env.PI_IMPLEMENTER_TOOLS;
    }
  });

  it("resolveTestExtensionPath returns undefined when the file is absent (T3)", async () => {
    const { resolveTestExtensionPath } = await import("../extensions/test-tool-ensure.ts");
    assert.equal(resolveTestExtensionPath(join(tmpdir(), "pi-t3-absent-proj")), undefined);
  });
});

describe("parseImplementerReport (T5)", () => {
  function assistantEvent(text: string): string {
    return JSON.stringify({
      type: "message_end",
      message: { role: "assistant", content: [{ type: "text", text }] },
    });
  }

  it("extracts summary and suggestedCommit from the last assistant message", async () => {
    const { parseImplementerReport } = await import("../extensions/implementer-report.ts");
    const stdout = [
      assistantEvent("First pass, still working."),
      assistantEvent(
        'Done.\n```json\n{"summary": "added retry backoff with jitter", "suggestedCommit": "feat(http): add retry backoff"}\n```',
      ),
    ].join("\n");

    const report = parseImplementerReport(stdout);

    assert.equal(report.summary, "added retry backoff with jitter");
    assert.equal(report.suggestedCommit, "feat(http): add retry backoff");
  });

  it("uses the final message when no JSON block is present", async () => {
    const { parseImplementerReport } = await import("../extensions/implementer-report.ts");
    const stdout = assistantEvent("Implemented the behavior and tests pass.");

    const report = parseImplementerReport(stdout);

    assert.equal(report.summary, "Implemented the behavior and tests pass.");
    assert.equal(report.suggestedCommit, undefined);
  });

  it("tolerates malformed JSON lines between events", async () => {
    const { parseImplementerReport } = await import("../extensions/implementer-report.ts");
    const stdout = [
      "{{{ not json",
      assistantEvent('ok\n```json\n{"summary": "touched one file", "suggestedCommit": "fix: handle null head"}\n```'),
      "}}} still not json",
    ].join("\n");

    const report = parseImplementerReport(stdout);

    assert.equal(report.summary, "touched one file");
    assert.equal(report.suggestedCommit, "fix: handle null head");
  });

  it("tolerates killed processes: empty and partial output do not throw", async () => {
    const { parseImplementerReport } = await import("../extensions/implementer-report.ts");

    assert.deepEqual(parseImplementerReport(""), { summary: "" });
    assert.deepEqual(parseImplementerReport("\n\n"), { summary: "" });
    // Killed mid-write: truncated JSON event, no closing braces.
    const partial = assistantEvent("half a mess").slice(0, 25);
    assert.deepEqual(parseImplementerReport(partial), { summary: "" });
  });

  it("falls back to the whole message when the JSON block is malformed", async () => {
    const { parseImplementerReport } = await import("../extensions/implementer-report.ts");
    const stdout = assistantEvent('Tried.\n```json\n{"summary": "broken\n```');

    const report = parseImplementerReport(stdout);

    assert.match(report.summary, /Tried\./);
    assert.equal(report.suggestedCommit, undefined);
  });
});

describe("parseImplementerReport blockedCommands", () => {
  function assistantEvent(text: string): string {
    return JSON.stringify({
      type: "message_end",
      message: { role: "assistant", content: [{ type: "text", text }] },
    });
  }

  function reportWith(json: string): string {
    return assistantEvent(`Done.\n\`\`\`json\n${json}\n\`\`\``);
  }

  it("parses valid blockedCommands entries alongside summary and suggestedCommit", async () => {
    const { parseImplementerReport } = await import("../extensions/implementer-report.ts");
    const stdout = reportWith(
      JSON.stringify({
        summary: "implemented header, blocked on verification",
        suggestedCommit: "feat(ui): add AppHeader",
        blockedCommands: [
          { command: "npx vitest run src/App.test.tsx", reason: "sandbox blocks cd chaining", mustRunNow: true },
          { command: "npx prettier --check src", mustRunNow: false },
        ],
      }),
    );

    const report = parseImplementerReport(stdout);

    assert.equal(report.summary, "implemented header, blocked on verification");
    assert.equal(report.suggestedCommit, "feat(ui): add AppHeader");
    assert.deepEqual(report.blockedCommands, [
      { command: "npx vitest run src/App.test.tsx", reason: "sandbox blocks cd chaining", mustRunNow: true },
      { command: "npx prettier --check src", mustRunNow: false },
    ]);
  });

  it("returns no blockedCommands when the report omits the field", async () => {
    const { parseImplementerReport } = await import("../extensions/implementer-report.ts");
    const stdout = reportWith(JSON.stringify({ summary: "plain report", suggestedCommit: "feat: x" }));

    const report = parseImplementerReport(stdout);

    assert.equal(report.summary, "plain report");
    assert.equal(report.blockedCommands, undefined);
  });

  it("drops the whole field when blockedCommands is not an array", async () => {
    const { parseImplementerReport } = await import("../extensions/implementer-report.ts");
    const stdout = reportWith(
      JSON.stringify({ summary: "s", blockedCommands: { command: "ls", mustRunNow: true } }),
    );

    const report = parseImplementerReport(stdout);

    assert.equal(report.summary, "s");
    assert.equal(report.blockedCommands, undefined);
  });

  it("drops malformed entries but keeps valid ones, never throws", async () => {
    const { parseImplementerReport } = await import("../extensions/implementer-report.ts");
    const stdout = reportWith(
      JSON.stringify({
        summary: "s",
        blockedCommands: [
          "npx vitest run",
          { reason: "no command", mustRunNow: true },
          { command: 42, mustRunNow: true },
          { command: "ls -la" },
          { command: "grep foo", mustRunNow: "yes" },
          null,
          { command: "npm test", mustRunNow: true },
        ],
      }),
    );

    const report = parseImplementerReport(stdout);

    assert.equal(report.summary, "s");
    assert.deepEqual(report.blockedCommands, [{ command: "npm test", mustRunNow: true }]);
  });

  it("keeps the empty-output and broken-block fallback contracts unchanged", async () => {
    const { parseImplementerReport } = await import("../extensions/implementer-report.ts");

    assert.deepEqual(parseImplementerReport(""), { summary: "" });
    const broken = reportWith('{"summary": "broken');
    const report = parseImplementerReport(broken);
    assert.match(report.summary, /Done\./);
    assert.equal(report.blockedCommands, undefined);
  });
});

describe("parseImplementerReport report schema (T2)", () => {
  function assistantEvent(text: string): string {
    return JSON.stringify({
      type: "message_end",
      message: { role: "assistant", content: [{ type: "text", text }] },
    });
  }

  function reportWith(json: string): string {
    return assistantEvent(`Done.\n\`\`\`json\n${json}\n\`\`\``);
  }

  it("parses status partial and complete", async () => {
    const { parseImplementerReport } = await import("../extensions/implementer-report.ts");

    const partial = parseImplementerReport(
      reportWith(JSON.stringify({ summary: "half done", status: "partial" })),
    );
    assert.equal(partial.summary, "half done");
    assert.equal(partial.status, "partial");

    const complete = parseImplementerReport(
      reportWith(JSON.stringify({ summary: "done", status: "complete" })),
    );
    assert.equal(complete.status, "complete");
  });

  it("ignores status values outside complete|partial", async () => {
    const { parseImplementerReport } = await import("../extensions/implementer-report.ts");

    const report = parseImplementerReport(
      reportWith(JSON.stringify({ summary: "s", status: "failed", nextSteps: "keep going" })),
    );
    assert.equal(report.status, undefined);
    assert.equal(report.nextSteps, "keep going");
  });

  it("keeps string findings and drops non-string entries", async () => {
    const { parseImplementerReport } = await import("../extensions/implementer-report.ts");

    const report = parseImplementerReport(
      reportWith(
        JSON.stringify({
          summary: "s",
          findings: ["extensions/a.ts exports parseX", 42, null, { path: "b.ts" }, "bash: go test ./..."],
        }),
      ),
    );

    assert.deepEqual(report.findings, ["extensions/a.ts exports parseX", "bash: go test ./..."]);
  });

  it("omits findings when the array is empty or not an array", async () => {
    const { parseImplementerReport } = await import("../extensions/implementer-report.ts");

    assert.equal(parseImplementerReport(reportWith(JSON.stringify({ summary: "s", findings: [] }))).findings, undefined);
    assert.equal(
      parseImplementerReport(reportWith(JSON.stringify({ summary: "s", findings: [1, null, {}] }))).findings,
      undefined,
    );
    assert.equal(
      parseImplementerReport(reportWith(JSON.stringify({ summary: "s", findings: "one file" }))).findings,
      undefined,
    );
  });

  it("parses nextSteps only when a string", async () => {
    const { parseImplementerReport } = await import("../extensions/implementer-report.ts");

    const ok = parseImplementerReport(
      reportWith(JSON.stringify({ summary: "s", nextSteps: "finish the ledger wiring" })),
    );
    assert.equal(ok.nextSteps, "finish the ledger wiring");

    const bad = parseImplementerReport(
      reportWith(JSON.stringify({ summary: "s", nextSteps: ["step 1", "step 2"] })),
    );
    assert.equal(bad.nextSteps, undefined);
  });

  it("parses alreadySatisfied only when a boolean", async () => {
    const { parseImplementerReport } = await import("../extensions/implementer-report.ts");

    const yes = parseImplementerReport(
      reportWith(JSON.stringify({ summary: "s", alreadySatisfied: true })),
    );
    assert.equal(yes.alreadySatisfied, true);

    const no = parseImplementerReport(
      reportWith(JSON.stringify({ summary: "s", alreadySatisfied: "yes" })),
    );
    assert.equal(no.alreadySatisfied, undefined);
  });

  it("parses all new fields together alongside the old ones", async () => {
    const { parseImplementerReport } = await import("../extensions/implementer-report.ts");

    const report = parseImplementerReport(
      reportWith(
        JSON.stringify({
          summary: "wrapped up partial work",
          suggestedCommit: "feat(x): y",
          status: "partial",
          findings: ["state.ts holds WorkflowState"],
          nextSteps: "wire the ledger into buildRetryTask",
          alreadySatisfied: false,
          blockedCommands: [{ command: "npm test", mustRunNow: true }],
        }),
      ),
    );

    assert.deepEqual(report, {
      summary: "wrapped up partial work",
      suggestedCommit: "feat(x): y",
      status: "partial",
      findings: ["state.ts holds WorkflowState"],
      nextSteps: "wire the ledger into buildRetryTask",
      alreadySatisfied: false,
      blockedCommands: [{ command: "npm test", mustRunNow: true }],
    });
  });

  it("reports without the new fields parse exactly as before", async () => {
    const { parseImplementerReport } = await import("../extensions/implementer-report.ts");

    assert.deepEqual(parseImplementerReport(""), { summary: "" });
    const report = parseImplementerReport(
      reportWith(JSON.stringify({ summary: "plain", suggestedCommit: "fix: x" })),
    );
    assert.deepEqual(report, { summary: "plain", suggestedCommit: "fix: x" });
  });
});


describe("runScoutSubprocess kill handling", () => {
  it("rejects with the abort reason when killed by signal", async () => {
    const { runScoutSubprocess } = await import("../extensions/scout-runner.ts");

    const agent: AgentConfig = {
      name: "test-agent",
      description: "Test",
      tools: [],
      systemPrompt: "",
      source: "embedded",
      filePath: "/fake/path.md",
    };

    await assert.rejects(
      runScoutSubprocess(agent, "test task", "/tmp", AbortSignal.abort()),
      /abort/i,
      "a signal-killed scout should reject with the abort reason, " +
        "not resolve with (no output)",
    );
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// T7 — subprocess diagnostics: spawn errors, stdout tails, named timeouts
// ═══════════════════════════════════════════════════════════════════════════════

describe("runRawPiProcess diagnostics (T7)", () => {
  it("reports the ENOENT message when PI_BIN names a missing binary", async () => {
    const { runRawPiProcess } = await import("../extensions/raw-process.ts");
    const prev = process.env.PI_BIN;
    process.env.PI_BIN = "/nonexistent/pi-binary-for-test";
    try {
      const res = await runRawPiProcess(["--version"], "/tmp", undefined, 5_000);
      assert.equal(res.exitCode, 1, "spawn failure resolves with a non-zero exit code");
      assert.match(
        res.stderr,
        /ENOENT|no such file/i,
        "spawn error message must be captured in stderr, not swallowed",
      );
    } finally {
      if (prev === undefined) delete process.env.PI_BIN;
      else process.env.PI_BIN = prev;
    }
  });

  it("names the timeout on stderr when the kill signal fires", async () => {
    const { runRawPiProcess } = await import("../extensions/raw-process.ts");
    const prev = process.env.PI_BIN;
    process.env.PI_BIN = "node";
    try {
      // node sleeps 60s; timeout 300ms → SIGKILL. Must settle promptly even
      // though the killed process is gone — a hung orchestrator is the exact
      // failure class this contract removes.
      const started = Date.now();
      const res = await runRawPiProcess(
        ["-e", "setTimeout(() => {}, 60000)"],
        "/tmp",
        undefined,
        300,
      );
      assert.equal(res.exitCode, 1, "killed process resolves non-zero");
      assert.match(
        res.stderr,
        /timed out after 300ms/,
        "timeout must be named explicitly so callers can distinguish it from hook/unit failures",
      );
      assert.ok(
        Date.now() - started < 5_000,
        "must settle promptly after the kill, not hang on lingering stdio pipes",
      );
    } finally {
      if (prev === undefined) delete process.env.PI_BIN;
      else process.env.PI_BIN = prev;
    }
  });
});

describe("runImplementerUnit diagnostics (T7)", () => {
  /** Write an executable fake pi: prints one assistant JSON event, then behaves per `tail`. */
  async function fakePi(tail: string): Promise<string> {
    const { writeFileSync, chmodSync, mkdtempSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const dir = mkdtempSync(join(tmpdir(), "pi-fake-"));
    const fake = join(dir, "fake-pi.sh");
    writeFileSync(
      fake,
      "#!/bin/sh\n" +
        "echo '{\"type\":\"message_end\",\"message\":{\"role\":\"assistant\",\"content\":[{\"type\":\"text\",\"text\":\"halfway there\"}]}}'\n" +
        tail,
    );
    chmodSync(fake, 0o755);
    return fake;
  }

  it("includes a stdout tail in the error when the unit exits non-zero", async () => {
    const { runImplementerUnit } = await import("../extensions/implementer-runner.ts");
    const prev = process.env.PI_BIN;
    process.env.PI_BIN = await fakePi("exit 3\n");
    try {
      const res = await runImplementerUnit("sys", "task", "/tmp", undefined, 5_000);
      assert.equal(typeof res.error, "string");
      assert.match(res.error!, /halfway there/, "error must carry a tail of captured stdout");
      assert.equal(res.summary, "halfway there", "parsed report survives alongside the error");
    } finally {
      if (prev === undefined) delete process.env.PI_BIN;
      else process.env.PI_BIN = prev;
    }
  });

  it("names timeouts and keeps the last assistant text when available", async () => {
    const { runImplementerUnit } = await import("../extensions/implementer-runner.ts");
    const prev = process.env.PI_BIN;
    // The fake must outlive the 400 ms wall clock (so the timeout fires) but
    // die soon after: the 3-round deadline handover is event-driven — child
    // exit unblocks its idle/report waits — so the runner settles with the
    // named timeout inside the test budget. The fully-hung-child worst case
    // (three report-less rounds, then SIGKILL) is covered in
    // deadline-handover.test.ts with a stub client.
    process.env.PI_BIN = await fakePi("sleep 3\n");
    try {
      const res = await runImplementerUnit("sys", "task", "/tmp", undefined, 400);
      assert.match(res.error ?? "", /timed out after 400ms/, "timeout must be named");
      assert.match(res.summary, /halfway there/, "partial assistant text must survive the kill");
    } finally {
      if (prev === undefined) delete process.env.PI_BIN;
      else process.env.PI_BIN = prev;
    }
  });

  it("flags timeouts and leads the error with the last assistant text, not raw JSONL", async () => {
    const { runImplementerUnit } = await import("../extensions/implementer-runner.ts");
    const prev = process.env.PI_BIN;
    // Same fixture as the test above: live past the wall clock, dead before
    // the handover's 5 s/30 s caps can burn the 15 s test budget.
    process.env.PI_BIN = await fakePi("sleep 3\n");
    try {
      const res = await runImplementerUnit("sys", "task", "/tmp", undefined, 400);
      assert.equal(res.timedOut, true, "timeout must be flagged structurally");
      assert.match(res.error ?? "", /halfway there/, "error context must be the assistant text");
      assert.doesNotMatch(
        res.error ?? "",
        /"type":"message_end"/,
        "raw JSONL must not be the primary error context on timeout",
      );
    } finally {
      if (prev === undefined) delete process.env.PI_BIN;
      else process.env.PI_BIN = prev;
    }
  });

  it("non-timeout failures carry no timedOut flag and keep the current error shape", async () => {
    const { runImplementerUnit } = await import("../extensions/implementer-runner.ts");
    const prev = process.env.PI_BIN;
    process.env.PI_BIN = await fakePi("exit 3\n");
    try {
      const res = await runImplementerUnit("sys", "task", "/tmp", undefined, 5_000);
      assert.equal(res.timedOut, undefined, "non-timeout failures must not be flagged");
      assert.match(res.error ?? "", /halfway there/, "stdout tail context is unchanged");
    } finally {
      if (prev === undefined) delete process.env.PI_BIN;
      else process.env.PI_BIN = prev;
    }
  });

  it("classifies exit-0 without a JSON report block as a missingReport failure", async () => {
    const { runImplementerUnit } = await import("../extensions/implementer-runner.ts");
    const prev = process.env.PI_BIN;
    // Assistant prose (a handover plea) but no ```json block, clean exit.
    process.env.PI_BIN = await fakePi("exit 0\n");
    try {
      const res = await runImplementerUnit("sys", "task", "/tmp", undefined, 5_000);
      assert.equal(res.missingReport, true, "prose-only turn must be flagged as missingReport");
      assert.match(res.error ?? "", /ended without the required JSON report/);
      assert.match(res.error ?? "", /halfway there/, "the final assistant text must be quoted");
    } finally {
      if (prev === undefined) delete process.env.PI_BIN;
      else process.env.PI_BIN = prev;
    }
  });

  it("classifies a broken JSON report block as missingReport too", async () => {
    const { runImplementerUnit } = await import("../extensions/implementer-runner.ts");
    const { writeFileSync, chmodSync, mkdtempSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const dir = mkdtempSync(join(tmpdir(), "pi-fake-"));
    const fake = join(dir, "fake-pi.sh");
    const event = JSON.stringify({
      type: "message_end",
      message: {
        role: "assistant",
        content: [{ type: "text", text: 'Tried.\n```json\n{"summary": "broken\n```' }],
      },
    });
    writeFileSync(fake, "#!/bin/sh\n" + `printf '%s\\n' '${event}'\n` + "exit 0\n");
    chmodSync(fake, 0o755);
    const prev = process.env.PI_BIN;
    process.env.PI_BIN = fake;
    try {
      const res = await runImplementerUnit("sys", "task", "/tmp", undefined, 5_000);
      assert.equal(res.missingReport, true, "a broken report block must be flagged");
      assert.match(res.error ?? "", /ended without the required JSON report/);
      assert.match(res.error ?? "", /Tried\./, "the final assistant text must be quoted");
    } finally {
      if (prev === undefined) delete process.env.PI_BIN;
      else process.env.PI_BIN = prev;
    }
  });

  it("keeps exit-0 with a valid JSON report block a success", async () => {
    const { runImplementerUnit } = await import("../extensions/implementer-runner.ts");
    const { writeFileSync, chmodSync, mkdtempSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const dir = mkdtempSync(join(tmpdir(), "pi-fake-"));
    const fake = join(dir, "fake-pi.sh");
    const event = JSON.stringify({
      type: "message_end",
      message: {
        role: "assistant",
        content: [
          {
            type: "text",
            text:
              'Done.\n```json\n{"summary": "added header", "suggestedCommit": "feat(ui): add header"}\n```',
          },
        ],
      },
    });
    writeFileSync(fake, "#!/bin/sh\n" + `printf '%s\\n' '${event}'\n` + "exit 0\n");
    chmodSync(fake, 0o755);
    const prev = process.env.PI_BIN;
    process.env.PI_BIN = fake;
    try {
      const res = await runImplementerUnit("sys", "task", "/tmp", undefined, 5_000);
      assert.equal(res.error, undefined, "a compliant report must not be an error");
      assert.equal(res.missingReport, undefined);
      assert.equal(res.summary, "added header");
      assert.equal(res.suggestedCommit, "feat(ui): add header");
    } finally {
      if (prev === undefined) delete process.env.PI_BIN;
      else process.env.PI_BIN = prev;
    }
  });
});
