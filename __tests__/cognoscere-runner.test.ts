import { describe, it } from "vitest";
import assert from "node:assert/strict";
import {
  DEFAULT_COGNOSCERE_TIMEOUT_MS,
  escalateThinking,
  getCognoscereTimeoutMs,
  runCognoscereJob,
  type CognoscereMilestone,
  type CognoscereSpawnOptions,
} from "../extensions/cognoscere-runner.ts";
import type { RpcExitInfo, RpcResponse, RpcUnitClient } from "../extensions/rpc-unit-client.ts";

interface ScriptStep {
  text?: string;
  stderr?: string;
  code?: number;
}

/** Minimal RPC client double whose prompt() replays one scripted final text. */
function fakeClient(step: ScriptStep): RpcUnitClient {
  let raw = "";
  let stderr = step.stderr ?? "";
  let exited = false;
  let exitCode = step.code ?? 0;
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

  return {
    send: () => {},
    command: () => Promise.resolve({ type: "response", success: true } as RpcResponse),
    prompt: () => {
      setTimeout(() => {
        if (step.text !== undefined) {
          emit({
            type: "message_end",
            message: { role: "assistant", content: [{ type: "text", text: step.text }] },
          });
        }
        setTimeout(() => exit(exitCode), 0);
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
}

/** Build a fake spawn that records each call and replays the scripted steps. */
function fakeSpawn(script: ScriptStep[]): {
  spawn: (options: CognoscereSpawnOptions) => RpcUnitClient;
  calls: CognoscereSpawnOptions[];
} {
  const calls: CognoscereSpawnOptions[] = [];
  return {
    calls,
    spawn: (options) => {
      const step = script[calls.length] ?? { text: "no scripted step", code: 1 };
      calls.push(options);
      return fakeClient(step);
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

  it("returns the second failure text without spawning a third child", async () => {
    const { spawn, calls } = fakeSpawn([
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
});

describe("cognoscere timeout and thinking resolution", () => {
  it("defaults to 300000 ms and honours env then configured budgets", () => {
    assert.equal(getCognoscereTimeoutMs({}), DEFAULT_COGNOSCERE_TIMEOUT_MS);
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
