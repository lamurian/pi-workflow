import { describe, it } from "vitest";
import assert from "node:assert/strict";
import {
  MAX_CONTEXT_BYTES,
  MAX_CONTEXT_LINES,
  parseCognoscereReport,
  renderCognoscereContext,
} from "../extensions/cognoscere-report.ts";
import type { CognoscereReport } from "../extensions/cognoscere-report.ts";

function reportBlock(value: unknown): string {
  return ["Some prose from the child.", "", "```json", JSON.stringify(value), "```"].join("\n");
}

const fullReport = {
  context: "## Distilled context\n\nUses the KV cache to avoid recomputation.",
  citations: [
    { citekey: "smith2020", title: "Caching in LLMs", source: "kb" },
    { citekey: "jones2021", title: "KV cache survey", source: "web", url: "https://example.com/x" },
  ],
  kbHits: [{ path: "notes/kv-cache.md", title: "KV cache" }, "notes/inference.md"],
  webSources: [{ url: "https://example.com/x", title: "Survey" }, "https://example.com/y"],
  notesStaged: ["outbox/kv-cache.md", "outbox/inference.md"],
  ingested: { commit: "abc1234deadbeef", created: 2, updated: 1, conflicts: 0 },
  gaps: ["benchmark numbers missing"],
  confidence: "high",
  capture: "ingest",
};

function sampleReport(overrides: Partial<CognoscereReport> = {}): CognoscereReport {
  return {
    context: "## Context\n\nBody.",
    citations: [],
    kbHits: [],
    webSources: [],
    notesStaged: [],
    ingested: {},
    gaps: [],
    confidence: "medium",
    capture: "none",
    ...overrides,
  };
}

describe("parseCognoscereReport", () => {
  it("parses the trailing JSON block into a typed report", () => {
    const text = ["Earlier attempt.", "", reportBlock(fullReport)].join("\n");
    const report = parseCognoscereReport(text);
    assert.ok(report, "report should parse");
    assert.match(report.context, /KV cache/);
    assert.deepEqual(
      report.citations.map((c) => c.citekey),
      ["smith2020", "jones2021"],
    );
    assert.equal(report.citations[1].source, "web");
    assert.equal(report.kbHits.length, 2);
    assert.equal(report.kbHits[0].path, "notes/kv-cache.md");
    assert.equal(report.webSources[1].url, "https://example.com/y");
    assert.deepEqual(report.notesStaged, ["outbox/kv-cache.md", "outbox/inference.md"]);
    assert.deepEqual(report.ingested, {
      commit: "abc1234deadbeef",
      created: 2,
      updated: 1,
      conflicts: 0,
    });
    assert.deepEqual(report.gaps, ["benchmark numbers missing"]);
    assert.equal(report.confidence, "high");
    assert.equal(report.capture, "ingest");
  });

  it("reads the last JSON block when several are present", () => {
    const text = [
      reportBlock({ ...fullReport, context: "first" }),
      reportBlock({ ...fullReport, context: "second" }),
    ].join("\n\n");
    const report = parseCognoscereReport(text);
    assert.ok(report);
    assert.equal(report.context, "second");
  });

  it("defaults missing fields instead of failing", () => {
    const report = parseCognoscereReport(reportBlock({ context: "only context" }));
    assert.ok(report);
    assert.deepEqual(report.citations, []);
    assert.deepEqual(report.gaps, []);
    assert.deepEqual(report.ingested, {});
    assert.equal(report.confidence, "medium");
    assert.equal(report.capture, "none");
  });

  it("maps numeric confidence onto a label", () => {
    const low = parseCognoscereReport(reportBlock({ context: "x", confidence: 0.2 }));
    const high = parseCognoscereReport(reportBlock({ context: "x", confidence: 0.9 }));
    assert.equal(low?.confidence, "low");
    assert.equal(high?.confidence, "high");
  });

  it("returns undefined when the block is absent", () => {
    assert.equal(parseCognoscereReport("No report here, just prose."), undefined);
    assert.equal(parseCognoscereReport(""), undefined);
  });

  it("returns undefined when the block is malformed", () => {
    assert.equal(parseCognoscereReport("```json\n{ not json }\n```"), undefined);
    assert.equal(parseCognoscereReport("```json\n[1, 2, 3]\n```"), undefined);
    assert.equal(parseCognoscereReport("```json\nnull\n```"), undefined);
  });

  it("returns undefined for a block carrying only implementer fields", () => {
    const implementer = reportBlock({
      status: "partial",
      summary: "stopped at the deadline",
      findings: ["one"],
      nextSteps: "finish later",
    });
    assert.equal(parseCognoscereReport(implementer), undefined);
  });

  it("recovers the prose before the block as the context when the field is empty", () => {
    const prose = "Kroenke 2003 puts the PHQ-2 screening cut-off at 3 @kroenke2003phq2.";
    const text = [prose, "", "```json", JSON.stringify({
      context: "   ",
      citations: [{ citekey: "kroenke2003phq2", title: "PHQ-2", source: "web" }],
      gaps: ["WHO-5 thresholds unverified"],
      confidence: "medium",
      capture: "skipped",
      reason: "nothing new to stage",
    }), "```"].join("\n");
    const report = parseCognoscereReport(text);
    assert.ok(report, "report should parse");
    assert.equal(report.context, prose);
    assert.equal(report.recoveredFromProse, true);
  });

  it("keeps a non-empty context field and never flags a recovery", () => {
    const report = parseCognoscereReport(reportBlock(fullReport));
    assert.ok(report);
    assert.match(report.context, /KV cache/);
    assert.equal(report.recoveredFromProse, undefined);
  });

  it("parses capture skipped with its reason", () => {
    const report = parseCognoscereReport(reportBlock({
      ...fullReport, capture: "skipped", reason: "nothing new to stage",
    }));
    assert.ok(report);
    assert.equal(report.capture, "skipped");
    assert.equal(report.reason, "nothing new to stage");
  });

  it("skips a trailing block that carries no cognoscere report key", () => {
    const text = [
      reportBlock({ ...fullReport, context: "the real answer" }),
      reportBlock({ status: "partial", findings: ["one"] }),
    ].join("\n\n");
    const report = parseCognoscereReport(text);
    assert.ok(report, "the earlier report block still parses");
    assert.equal(report.context, "the real answer");
  });

  it("recovers the context from capture.reusableSummary when context is an object", () => {
    const text = [
      "```json",
      JSON.stringify({
        context: { question: "how does the display work?", mode: "quick" },
        confidence: { overall: 0.74 },
        capture: { reusableSummary: "Suggestion display: marks not nodes." },
      }),
      "```",
    ].join("\n");
    const report = parseCognoscereReport(text);
    assert.ok(report, "off-schema report still parses");
    assert.equal(report.context, "Suggestion display: marks not nodes.");
    assert.equal(report.recoveredFromField, "capture.reusableSummary");
    assert.equal(report.recoveredFromProse, undefined);
  });

  it("prefers a top-level summary over capture.reusableSummary", () => {
    const report = parseCognoscereReport(
      ["```json", JSON.stringify({
        context: { mode: "quick" },
        summary: "Top-level summary wins.",
        capture: { reusableSummary: "ignored" },
      }), "```"].join("\n"),
    );
    assert.ok(report);
    assert.equal(report.context, "Top-level summary wins.");
    assert.equal(report.recoveredFromField, "summary");
  });

  it("reads a confidence object's overall score", () => {
    const high = parseCognoscereReport(
      reportBlock({ context: "x", confidence: { overall: 0.74 } }),
    );
    const low = parseCognoscereReport(
      reportBlock({ context: "x", confidence: { overall: 0.2 } }),
    );
    assert.equal(high?.confidence, "high");
    assert.equal(low?.confidence, "low");
  });
});

describe("renderCognoscereContext", () => {
  it("keeps a short context intact and emits the footer", () => {
    const report = parseCognoscereReport(reportBlock(fullReport));
    assert.ok(report);
    const rendered = renderCognoscereContext(report);
    assert.ok(rendered.startsWith(report.context.split("\n")[0]), rendered);
    assert.doesNotMatch(rendered, /context truncated/);
    assert.ok(rendered.length > report.context.length);
  });

  it("carries citations, staged notes, ingest commit, gaps and confidence in the footer", () => {
    const report = parseCognoscereReport(reportBlock(fullReport));
    assert.ok(report);
    const rendered = renderCognoscereContext(report);
    const footer = rendered.slice(rendered.lastIndexOf("\n---\n"));
    assert.match(footer, /Citations:.*smith2020/);
    assert.match(footer, /Citations:.*jones2021/);
    assert.match(footer, /Notes staged:.*outbox\/kv-cache\.md/);
    assert.match(footer, /Ingest commit: abc1234deadbeef/);
    assert.match(footer, /created 2/);
    assert.match(footer, /updated 1/);
    assert.match(footer, /conflicts 0/);
    assert.match(footer, /Gaps:.*benchmark numbers missing/);
    assert.match(footer, /Confidence: high/);
  });

  it("renders a recovery note above the footer for a context recovered from prose", () => {
    const report = parseCognoscereReport([
      "The cut-off is 3 @kroenke2003phq2.",
      "",
      "```json",
      JSON.stringify({ context: "", citations: [{ citekey: "kroenke2003phq2" }], gaps: [], confidence: "medium" }),
      "```",
    ].join("\n"));
    assert.ok(report);
    const rendered = renderCognoscereContext(report);
    const noteAt = rendered.indexOf("context recovered from the child's prose");
    const footerAt = rendered.indexOf("\n---\n");
    assert.ok(noteAt > 0, rendered);
    assert.ok(footerAt > noteAt, "the note sits above the footer");
    assert.match(rendered, /Citations:.*kroenke2003phq2/);
  });

  it("renders a recovery note naming the source field for a field-recovered context", () => {
    const report = parseCognoscereReport(
      ["```json", JSON.stringify({
        context: { mode: "quick" },
        capture: { reusableSummary: "Suggestion display: marks not nodes." },
      }), "```"].join("\n"),
    );
    assert.ok(report);
    const rendered = renderCognoscereContext(report);
    const noteAt = rendered.indexOf("context recovered from `capture.reusableSummary`");
    const footerAt = rendered.indexOf("\n---\n");
    assert.ok(noteAt > 0, rendered);
    assert.ok(footerAt > noteAt, "the note sits above the footer");
  });

  it("renders a skipped capture and its reason in the footer", () => {
    const report = parseCognoscereReport(reportBlock({
      ...fullReport, capture: "skipped", reason: "nothing new to stage", notesStaged: [], ingested: {},
    }));
    assert.ok(report);
    const rendered = renderCognoscereContext(report);
    const footer = rendered.slice(rendered.lastIndexOf("\n---\n"));
    assert.match(footer, /Capture: skipped/);
    assert.match(footer, /nothing new to stage/);
    assert.match(footer, /Notes staged: none/);
  });

  it("truncates context at 120 lines and flags it", () => {
    const context = Array.from({ length: 200 }, (_, i) => `line ${i + 1}`).join("\n");
    const rendered = renderCognoscereContext(sampleReport({ context }));
    assert.match(rendered, /context truncated/);
    const body = rendered.split("\n\n> [context truncated")[0];
    assert.equal(body.split("\n").length, MAX_CONTEXT_LINES);
    assert.doesNotMatch(body, /line 121/);
  });

  it("truncates context at 6 KB and flags it", () => {
    const line = "x".repeat(100);
    const context = Array.from({ length: 100 }, () => line).join("\n");
    assert.ok(Buffer.byteLength(context, "utf8") > MAX_CONTEXT_BYTES);
    const rendered = renderCognoscereContext(sampleReport({ context }));
    assert.match(rendered, /context truncated/);
    const body = rendered.split("\n\n> [context truncated")[0];
    assert.ok(Buffer.byteLength(body, "utf8") <= MAX_CONTEXT_BYTES, `${Buffer.byteLength(body, "utf8")} bytes`);
    assert.ok(body.length < context.length);
  });

  it("labels an uncited answer with a no-citations marker above the footer", () => {
    const rendered = renderCognoscereContext(
      sampleReport({ context: "## Context\n\nBody.", citations: [] }),
    );
    const markerAt = rendered.indexOf("> [no citations: unverified model knowledge]");
    const footerAt = rendered.indexOf("\n---\n");
    assert.ok(markerAt > 0, rendered);
    assert.ok(footerAt > markerAt, "the marker sits above the footer");
    assert.ok(
      rendered.slice(markerAt, footerAt).includes("no citations"),
      "the marker is its own part, not inside the footer",
    );
  });

  it("emits no no-citations marker when the report carries a citation", () => {
    const rendered = renderCognoscereContext(
      sampleReport({ citations: [{ citekey: "smith2020" }] }),
    );
    assert.doesNotMatch(rendered, /no citations: unverified model knowledge/);
  });

  it("still renders the footer for a truncated context", () => {
    const context = Array.from({ length: 500 }, (_, i) => `line ${i + 1}`).join("\n");
    const rendered = renderCognoscereContext(
      sampleReport({ context, confidence: "low", gaps: ["no benchmark"] }),
    );
    assert.match(rendered, /context truncated/);
    assert.match(rendered, /Gaps: no benchmark/);
    assert.match(rendered, /Confidence: low/);
  });
});
