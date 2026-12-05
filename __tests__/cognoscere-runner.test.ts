import { describe, it } from "vitest";
import assert from "node:assert/strict";
import {
  DEFAULT_COGNOSCERE_TIMEOUT_MS,
  MAX_FINAL_TEXT_CHARS,
  escalateThinking,
  getCognoscereTimeoutMs,
  runCognoscereJob,
  type CognoscereMilestone,
  type CognoscereSpawnOptions,
} from "../extensions/cognoscere-runner.ts";
import type { RpcExitInfo, RpcResponse, RpcUnitClient } from "../extensions/rpc-unit-client.ts";
import { COGNOSCERE_WRAP_UP_STEER_MESSAGE } from "../extensions/unit-steers.ts";

interface ScriptStep {
  text?: string;
  stderr?: string;
  code?: number;
  /** Stay alive this many ms after the initial prompt instead of exiting at once. */
  holdMs?: number;
  /** `agent_end` events emitted after the message_end, before the child exits. */
  agentEnd?: { willRetry: boolean }[];
  /** A second assistant message emitted after the agent_end events. */
  lateText?: string;
  /** Delay before lateText, so a test can prove an earlier event did not settle the attempt. */
  lateTextDelayMs?: number;
}

/** Steer prompts a fake client received, so a test can assert what the child was told. */
interface RecordedClient {
  client: RpcUnitClient;
  steerPrompts: string[];
}

/** Minimal RPC client double whose prompt() replays one scripted final text. */
function fakeClient(step: ScriptStep): RecordedClient {
  let raw = "";
  let stderr = step.stderr ?? "";
  let exited = false;
  let exitCode = step.code ?? 0;
  const steerPrompts: string[] = [];
  const eventListeners = new Set<(event: Record<string, unknown>) => void>();
  const exitListeners = new Set<(info: RpcExitInfo) => void>();

  const emit = (event: Record<string, unknown>): void => {
    raw += JSON.stringify(event) + "\n";
    for (const listener of eventListeners) listener(event);
  };
  const exit = (code: number): void => {
    if (exited) return;
    exited = true;
    exitCode = code;
    for (const listener of exitListeners) listener({ code });
    exitListeners.clear();
  };

  const client: RpcUnitClient = {
    send: () => {},
    command: () => Promise.resolve({ type: "response", success: true } as RpcResponse),
    prompt: (message, streamingBehavior) => {
      if (streamingBehavior === "steer") {
        steerPrompts.push(message);
        return;
      }
      setTimeout(() => {
        if (step.text !== undefined) {
          emit({
            type: "message_end",
            message: { role: "assistant", content: [{ type: "text", text: step.text }] },
          });
        }
        for (const end of step.agentEnd ?? []) emit({ type: "agent_end", willRetry: end.willRetry });
        if (step.lateText !== undefined) {
          const late = setTimeout(() => {
            emit({
              type: "message_end",
              message: { role: "assistant", content: [{ type: "text", text: step.lateText }] },
            });
          }, step.lateTextDelayMs ?? 0);
          late.unref?.();
        }
        const alive = setTimeout(() => exit(exitCode), step.holdMs ?? 0);
        alive.unref?.();
      }, 0);
    },
    steer: () => {},
    shutdown: () => Promise.resolve(),
    kill: () => exit(1),
    onEvent: (listener) => {
      eventListeners.add(listener);
      return () => eventListeners.delete(listener);
    },
    onExit: (listener) => {
      if (exited) {
        listener({ code: exitCode });
        return () => {};
      }
      exitListeners.add(listener);
      return () => exitListeners.delete(listener);
    },
    rawStdout: () => raw,
    stderrText: () => stderr,
    isAlive: () => !exited,
  };
  return { client, steerPrompts };
}

/** Build a fake spawn that records each call and replays the scripted steps. */
function fakeSpawn(script: ScriptStep[]): {
  spawn: (options: CognoscereSpawnOptions) => RpcUnitClient;
  calls: CognoscereSpawnOptions[];
  steers: string[][];
} {
  const calls: CognoscereSpawnOptions[] = [];
  const steers: string[][] = [];
  return {
    calls,
    steers,
    spawn: (options) => {
      const step = script[calls.length] ?? { text: "no scripted step", code: 1 };
      calls.push(options);
      const { client, steerPrompts } = fakeClient(step);
      steers.push(steerPrompts);
      return client;
    },
  };
}

/** A child final message carrying a parseable research report. */
function reportText(context: string): string {
  return [
    "Research complete.",
    "",
    "```json",
    JSON.stringify({
      context,
      citations: [{ citekey: "smith2020", title: "Caching in LLMs", source: "kb" }],
      notesStaged: [],
      ingested: {},
      gaps: [],
      confidence: "high",
      capture: "none",
    }),
    "```",
  ].join("\n");
}

const BASE_OPTIONS = {
  systemPrompt: "You are cognoscere.",
  task: "How do KV caches work?",
  cwd: "/tmp",
  root: "/kb/paradocs",
  timeoutMs: 5_000,
};

/**
 * A report block whose `context` is empty, with no prose before it.
 *
 * Nothing precedes the fence, so prose recovery has nothing to fall back on
 * and the attempt really is context-less.
 */
function emptyContextText(): string {
  return [
    "```json",
    JSON.stringify({
      context: "   ",
      citations: [{ citekey: "kroenke2003phq2", title: "PHQ-2", source: "web" }],
      notesStaged: [],
      ingested: {},
      gaps: ["WHO-5 thresholds unverified"],
      confidence: "medium",
      capture: "none",
    }),
    "```",
  ].join("\n");
}

describe("runCognoscereJob report-or-fail", () => {
  it("fails a report-less child with its output tail instead of a success", async () => {
    const { spawn, calls } = fakeSpawn([
      { text: "first attempt found nothing (tail-marker-one)", code: 0 },
      { text: "second attempt also found nothing (tail-marker-two)", code: 0 },
    ]);

    const result = await runCognoscereJob({ ...BASE_OPTIONS, spawn });

    assert.equal(result.ok, false, "a report-less child is never a silent success");
    assert.equal(result.context, undefined);
    assert.equal(calls.length, 2, "the failure is retried once");
    assert.match(result.error ?? "", /without a parseable JSON report/);
    assert.match(result.error ?? "", /tail-marker-two/, "the failure carries the child output tail");
    assert.match(result.error ?? "", /child output tail/);
  });

  it("fails a child whose only block is implementer-shaped", async () => {
    const implementerShaped = [
      "Stopping at the deadline.",
      "",
      "```json",
      JSON.stringify({ status: "partial", summary: "half done", findings: ["a"], nextSteps: "rest" }),
      "```",
    ].join("\n");
    const { spawn, calls } = fakeSpawn([
      { text: implementerShaped, code: 0 },
      { text: implementerShaped, code: 0 },
    ]);

    const result = await runCognoscereJob({ ...BASE_OPTIONS, spawn });

    assert.equal(result.ok, false, "an implementer-shaped block is never a research success");
    assert.equal(result.missingReport, true);
    assert.equal(result.context, undefined);
    assert.equal(calls.length, 2, "the report-less child is retried once");
  });

  it("carries the last child text for a report-less job", async () => {
    const longText = "x".repeat(MAX_FINAL_TEXT_CHARS + 1_000);
    const { spawn } = fakeSpawn([
      { text: "first attempt marker", code: 1 },
      { text: longText, code: 1 },
    ]);

    const result = await runCognoscereJob({ ...BASE_OPTIONS, spawn });

    assert.equal(result.ok, false);
    assert.equal(result.finalText?.length, MAX_FINAL_TEXT_CHARS, "the last child text is capped");
    assert.match(result.finalText ?? "", /^x+$/, "the final text is the last attempt's message");
  });

  it("retries a failed attempt once with the thinking level escalated one step", async () => {
    const { spawn, calls } = fakeSpawn([
      { text: "I could not reach a conclusion.", code: 0 },
      { text: reportText("KV caches reuse attention keys and values."), code: 0 },
    ]);
    const milestones: CognoscereMilestone[] = [];

    const result = await runCognoscereJob({
      ...BASE_OPTIONS,
      spawn,
      onMilestone: (milestone) => milestones.push(milestone),
    });

    assert.equal(result.ok, true);
    assert.equal(result.attempts, 2);
    assert.deepEqual(
      calls.map((call) => call.thinking),
      ["medium", "high"],
      "the retry runs one thinking rung above the initial medium attempt",
    );
    assert.match(result.context ?? "", /KV caches reuse attention keys/);
    assert.match(result.context ?? "", /Citations:.*smith2020/);
    assert.deepEqual(
      milestones.map((milestone) => milestone.kind),
      ["spawn", "retry", "spawn", "complete"],
    );
  });

  it("returns the second failure text without spawning a third child", async () => {    const { spawn, calls } = fakeSpawn([
      { text: "first failure marker", code: 1 },
      { text: "second failure marker", code: 1 },
      { text: reportText("never reached"), code: 0 },
    ]);

    const result = await runCognoscereJob({ ...BASE_OPTIONS, spawn });

    assert.equal(result.ok, false);
    assert.equal(calls.length, 2, "no third spawn after the second failure");
    assert.equal(result.attempts, 2);
    assert.equal(result.thinking, "high");
    assert.match(result.error ?? "", /second failure marker/, "the second failure text is returned");
    assert.doesNotMatch(result.error ?? "", /never reached/, "the third scripted step never runs");
  });

  it("treats a report whose context is empty as a failed attempt instead of a success", async () => {
    const { spawn, calls } = fakeSpawn([
      { text: emptyContextText(), code: 0 },
      { text: reportText("KV caches reuse attention keys and values."), code: 0 },
    ]);
    const milestones: CognoscereMilestone[] = [];

    const result = await runCognoscereJob({
      ...BASE_OPTIONS,
      spawn,
      onMilestone: (milestone) => milestones.push(milestone),
    });

    assert.equal(calls.length, 2, "the context-less first attempt is retried, not accepted");
    assert.deepEqual(
      milestones.map((milestone) => milestone.kind),
      ["spawn", "retry", "spawn", "complete"],
      "the context-less attempt never completes the job",
    );
    assert.equal(result.ok, true, "the healthy second attempt still succeeds");
    assert.match(result.context ?? "", /KV caches reuse attention keys/);
  });

  it("retries an empty-context attempt once with the thinking level escalated one step", async () => {
    const { spawn, calls } = fakeSpawn([
      { text: emptyContextText(), code: 0 },
      { text: reportText("Second attempt answer."), code: 0 },
    ]);

    const result = await runCognoscereJob({ ...BASE_OPTIONS, spawn });

    assert.deepEqual(
      calls.map((call) => call.thinking),
      ["medium", "high"],
      "an empty-context attempt escalates thinking exactly one rung",
    );
    assert.equal(result.attempts, 2);
    assert.equal(result.thinking, "high");
  });

  it("names the empty context in the second-attempt failure text", async () => {
    const { spawn, calls } = fakeSpawn([
      { text: emptyContextText(), code: 0 },
      { text: emptyContextText(), code: 0 },
      { text: reportText("never reached"), code: 0 },
    ]);

    const result = await runCognoscereJob({ ...BASE_OPTIONS, spawn });

    assert.equal(result.ok, false, "two context-less attempts are never reported as a success");
    assert.equal(result.context, undefined);
    assert.equal(calls.length, 2, "no third spawn after the second empty context");
    assert.match(result.error ?? "", /empty context/i, "the failure names the empty context");
    assert.match(result.error ?? "", /WHO-5 thresholds unverified/, "the child text is still carried");
  });
});

describe("cognoscere settled agent_end", () => {
  it("ends a report-less attempt at agent_end(willRetry:false) instead of waiting for the timeout", async () => {
    const { spawn, calls } = fakeSpawn([
      { text: "no report from the first attempt", agentEnd: [{ willRetry: false }], holdMs: 5_000 },
      { text: "no report from the second attempt", agentEnd: [{ willRetry: false }], holdMs: 5_000 },
    ]);
    const started = Date.now();

    const result = await runCognoscereJob({ ...BASE_OPTIONS, spawn, timeoutMs: 10_000 });
    const elapsed = Date.now() - started;

    assert.equal(calls.length, 2, "the report-less end is retried exactly once");
    assert.equal(result.ok, false);
    assert.equal(result.missingReport, true);
    assert.equal(result.timedOut, undefined, "a settled run is not a timeout");
    assert.ok(elapsed < 2_000, `the attempt settled well before timeoutMs (took ${elapsed}ms)`);
  });

  it("ignores a retry-pending agent_end and accepts the usable report that follows", async () => {
    const { spawn, calls } = fakeSpawn([
      {
        text: "still working",
        agentEnd: [{ willRetry: true }],
        lateText: reportText("KV caches reuse attention keys and values."),
        lateTextDelayMs: 100,
        holdMs: 5_000,
      },
    ]);

    const result = await runCognoscereJob({ ...BASE_OPTIONS, spawn, timeoutMs: 10_000 });

    assert.equal(calls.length, 1, "the retry-pending agent_end does not force a second spawn");
    assert.equal(result.ok, true, "the report emitted after the retry-pending end still succeeds");
    assert.match(result.context ?? "", /KV caches reuse attention keys/);
  });
});

describe("cognoscere soft deadline steer", () => {
  it("names the research report fields instead of the implementer ones", () => {
    for (const field of ["context", "citations", "gaps", "confidence"]) {
      assert.match(COGNOSCERE_WRAP_UP_STEER_MESSAGE, new RegExp(field), `names ${field}`);
    }
    assert.doesNotMatch(COGNOSCERE_WRAP_UP_STEER_MESSAGE, /status|findings|nextSteps/i);
  });

  it("states the context and confidence field types", () => {
    for (const field of [
      "context",
      "citations",
      "kbHits",
      "webSources",
      "notesStaged",
      "ingested",
      "gaps",
      "confidence",
      "capture",
    ]) {
      assert.match(COGNOSCERE_WRAP_UP_STEER_MESSAGE, new RegExp(field), `names ${field}`);
    }
    assert.doesNotMatch(COGNOSCERE_WRAP_UP_STEER_MESSAGE, /status|findings|nextSteps/i);
    assert.match(
      COGNOSCERE_WRAP_UP_STEER_MESSAGE,
      /context must be a non-empty markdown string/i,
      "context is stated as a non-empty markdown string",
    );
    assert.match(
      COGNOSCERE_WRAP_UP_STEER_MESSAGE,
      /confidence must be "low", "medium" or "high"/i,
      "confidence is stated as low, medium or high",
    );
  });

  it("steers the research child at 70% of the budget with the cognoscere message", async () => {
    const { spawn, calls, steers } = fakeSpawn([
      { holdMs: 400, code: 1 },
      { holdMs: 400, code: 1 },
    ]);

    const result = await runCognoscereJob({ ...BASE_OPTIONS, spawn, timeoutMs: 120 });

    assert.equal(result.ok, false, "a child that never reports is a failure");
    assert.equal(calls.length, 2, "the report-less child is retried once");
    assert.deepEqual(
      steers[0],
      [COGNOSCERE_WRAP_UP_STEER_MESSAGE],
      "the child receives the cognoscere wrap-up steer once, not the implementer one",
    );
  });
});

describe("cognoscere timeout and thinking resolution", () => {
  it("defaults to 180000 ms and honours env then configured budgets", () => {
    assert.equal(DEFAULT_COGNOSCERE_TIMEOUT_MS, 180_000);
    assert.equal(getCognoscereTimeoutMs({}), 180_000);
    assert.equal(getCognoscereTimeoutMs({ PI_COGNOSCERE_TIMEOUT_MS: "12000" }, 44_000), 12_000);
    assert.equal(getCognoscereTimeoutMs({}, 44_000), 44_000);
    assert.equal(getCognoscereTimeoutMs({ PI_COGNOSCERE_TIMEOUT_MS: "nope" }, 44_000), 44_000);
  });

  it("escalates medium to high, high to max, and clamps at max", () => {
    assert.equal(escalateThinking("medium"), "high");
    assert.equal(escalateThinking("high"), "max");
    assert.equal(escalateThinking("max"), "max");
  });
});
