import { describe, it } from "vitest";
import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import {
  buildCognoscereArgs,
  buildCognoscereEnv,
  cognoscereExtensionDirs,
  cognoscereExtensionNames,
  cognoscereTools,
  resolveParadocsRoot,
} from "../extensions/cognoscere-args.ts";

describe("resolveParadocsRoot", () => {
  it("prefers PI_PARADOCS_DIR when set", () => {
    const root = resolveParadocsRoot({ PI_PARADOCS_DIR: "/opt/paradocs" }, () => ({
      path: "/home/u/.pi/settings.json",
      data: { packages: ["/somewhere/else/paradocs"] },
    }));
    assert.equal(root, resolve("/opt/paradocs"));
  });

  it("falls back to the settings package whose basename is paradocs", () => {
    const root = resolveParadocsRoot({}, () => ({
      path: "/home/u/.pi/settings.json",
      data: { packages: ["npm:@scope/other", "/abs/path/paradocs"] },
    }));
    assert.equal(root, resolve("/abs/path/paradocs"));
  });

  it("resolves a relative settings package against the settings file", () => {
    const root = resolveParadocsRoot({}, () => ({
      path: "/home/u/.pi/settings.json",
      data: { packages: [{ source: "../packages/paradocs" }] },
    }));
    assert.equal(root, resolve("/home/u/packages/paradocs"));
  });

  it("returns undefined when no paradocs package exists", () => {
    assert.equal(
      resolveParadocsRoot({}, () => ({
        path: "/home/u/.pi/settings.json",
        data: { packages: ["npm:some-other-package"] },
      })),
      undefined,
    );
    assert.equal(resolveParadocsRoot({}, () => undefined), undefined);
    assert.equal(resolveParadocsRoot({}), undefined);
  });
});

describe("buildCognoscereEnv", () => {
  it("strips the read-only switches and sets the job marker", () => {
    const env = buildCognoscereEnv({
      PATH: "/usr/bin",
      PARADOCS_READONLY: "1",
      PI_UNIT_FILE: "/tmp/unit.json",
      PI_CONTRACT_GUARD_FILE: "/tmp/guard.json",
    });
    assert.equal(env.PATH, "/usr/bin");
    assert.equal(env.PARADOCS_READONLY, undefined);
    assert.equal(env.PI_UNIT_FILE, undefined);
    assert.equal(env.PI_CONTRACT_GUARD_FILE, undefined);
    assert.ok(env.PI_COGNOSCERE_JOB, "job marker must be set");
  });

  it("keeps unrelated env entries and never mutates the input", () => {
    const input: Record<string, string | undefined> = {
      HOME: "/home/u",
      PARADOCS_READONLY: "true",
    };
    const env = buildCognoscereEnv(input, "job-1");
    assert.equal(env.HOME, "/home/u");
    assert.equal(env.PI_COGNOSCERE_JOB, "job-1");
    assert.equal(input.PARADOCS_READONLY, "true", "input env is untouched");
  });
});

describe("buildCognoscereArgs", () => {
  const root = "/kb/paradocs";
  const names = (depth: "quick" | "standard" | "deep", capture: "none" | "stage" | "ingest") =>
    cognoscereExtensionNames(depth, capture);

  function flags(args: string[], flag: string): string[] {
    const out: string[] = [];
    for (let i = 0; i < args.length; i += 1) {
      if (args[i] === flag && i + 1 < args.length) out.push(args[i + 1]);
    }
    return out;
  }

  it("grants quick depth KB read tools only and stays offline", () => {
    const args = buildCognoscereArgs(root, "quick", "none", "prompt");
    const tools = flags(args, "--tools")[0].split(",");
    assert.ok(tools.includes("search_para_docs"));
    assert.ok(tools.includes("gather_evidence"));
    assert.ok(!tools.includes("web_search"), "no web tools at quick depth");
    assert.ok(!tools.includes("stage_para_docs"), "no writes at quick depth");
    assert.ok(!tools.includes("read"), "quick depth stays KB-search-only, no file reads");
    assert.ok(args.includes("--offline"), "quick is KB-only, so offline is passed");
  });

  it("grants the read tool at standard depth and at deep depth", () => {
    for (const depth of ["standard", "deep"] as const) {
      const tools = cognoscereTools(depth, "none").split(",");
      assert.ok(tools.includes("read"), `read is granted at ${depth} depth`);
    }
  });

  it("grants resolve_citation at standard depth while verification stays deep-only", () => {
    const standard = cognoscereTools("standard", "stage").split(",");
    const deep = cognoscereTools("deep", "ingest").split(",");
    assert.ok(standard.includes("resolve_citation"), "standard depth resolves citations");
    assert.ok(!standard.includes("verify_quote"), "quote verification stays deep-only");
    assert.ok(!standard.includes("verify_source"), "source verification stays deep-only");
    assert.ok(deep.includes("verify_quote"));
    assert.ok(deep.includes("verify_source"));
  });

  it("grants standard depth web and staging tools without offline", () => {
    const args = buildCognoscereArgs(root, "standard", "stage", "prompt");
    const tools = flags(args, "--tools")[0].split(",");
    assert.ok(tools.includes("web_search"));
    assert.ok(tools.includes("stage_para_docs"));
    assert.ok(tools.includes("read"), "standard depth may open the notes it found");
    assert.ok(tools.includes("resolve_citation"), "standard depth resolves its citekeys");
    assert.ok(!tools.includes("ingest_para_outbox"), "stage capture never ingests");
    assert.ok(!args.includes("--offline"), "never offline while web tools are granted");
  });

  it("grants ingest only when deep capture is ingest", () => {
    const tools = cognoscereTools("deep", "ingest");
    assert.match(tools, /verify_quote/);
    assert.match(tools, /resolve_citation/);
    assert.match(tools, /ingest_para_outbox/);
    assert.ok(!cognoscereTools("deep", "stage").includes("ingest_para_outbox"));
  });

  it("loads exactly the extension dirs the depth/capture pair needs", () => {
    assert.deepEqual(names("quick", "none"), ["para-recall", "para-knowledge"]);
    assert.deepEqual(names("standard", "none"), [
      "para-recall",
      "para-knowledge",
      "web-search",
      "link-summarizer",
    ]);
    assert.deepEqual(names("standard", "ingest"), [
      "para-recall",
      "para-knowledge",
      "web-search",
      "link-summarizer",
      "para-outbox",
      "yaml-enforcer",
    ]);
    assert.deepEqual(names("deep", "none"), [
      "para-recall",
      "para-knowledge",
      "web-search",
      "link-summarizer",
      "para-evidence",
    ]);
    assert.deepEqual(names("deep", "stage"), [
      "para-recall",
      "para-knowledge",
      "web-search",
      "link-summarizer",
      "para-evidence",
      "para-outbox",
      "yaml-enforcer",
    ]);

    const args = buildCognoscereArgs(root, "deep", "stage", "prompt");
    assert.equal(args[0], "--mode");
    assert.equal(args[1], "rpc");
    assert.ok(args.includes("--no-extensions"));
    assert.ok(args.includes("--no-skills"));
    const eFlags = flags(args, "-e");
    assert.deepEqual(
      eFlags,
      cognoscereExtensionDirs(root, "deep", "stage"),
    );
    for (const dir of eFlags) assert.ok(dir.startsWith(join(root, "extensions")));
  });

  it("wires session, model, thinking and system prompt", () => {
    const args = buildCognoscereArgs(
      root,
      "standard",
      "none",
      "You are cognoscere.",
      "anthropic/claude-sonnet-4",
      "high",
      { dir: "/tmp/sessions", id: "abc" },
    );
    assert.deepEqual(flags(args, "--session-dir"), ["/tmp/sessions"]);
    assert.deepEqual(flags(args, "--session-id"), ["abc"]);
    assert.deepEqual(flags(args, "--model"), ["anthropic/claude-sonnet-4"]);
    assert.deepEqual(flags(args, "--thinking"), ["high"]);
    assert.deepEqual(flags(args, "--append-system-prompt"), ["You are cognoscere."]);
    assert.ok(!args.includes("--no-session"));
  });

  it("omits the optional model and prompt flags when absent", () => {
    const args = buildCognoscereArgs(root, "quick", "none", "   ");
    assert.ok(!args.includes("--model"));
    assert.ok(!args.includes("--append-system-prompt"));
    assert.ok(args.includes("--no-session"));
  });
});
