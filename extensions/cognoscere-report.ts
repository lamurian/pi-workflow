// The cognoscere child's report contract: parse the trailing JSON report
// block its final message carries, then render the distilled context block
// (capped) plus the footer of evidence the main session receives.

import { recoverConfidence, recoverContextField } from "./cognoscere-report-recover.ts";

/** Maximum context lines kept before truncation. */
export const MAX_CONTEXT_LINES = 120;

/** Maximum context bytes (6 KB) kept before truncation. */
export const MAX_CONTEXT_BYTES = 6 * 1024;

/** One resolved citation, addressed by its citekey. */
export interface CognoscereCitation {
  citekey: string;
  title?: string;
  source?: "kb" | "web";
  url?: string;
}

/** A knowledge-base hit the child considered. */
export interface CognoscereKbHit {
  path?: string;
  title?: string;
}

/** A web source the child consulted. */
export interface CognoscereWebSource {
  url: string;
  title?: string;
}

/** The result of the child's single end-of-run ingest. */
export interface CognoscereIngest {
  commit?: string;
  created?: number;
  updated?: number;
  conflicts?: number;
}

/** Confidence in the distilled context. */
export type CognoscereConfidence = "low" | "medium" | "high";

/**
 * What the child reported doing to the KB.
 *
 * `skipped` is the child's own report value (nothing worth capturing); the
 * request side never sends it, it only arrives in a report block.
 */
export type CognoscereCapture = "none" | "skipped" | "stage" | "ingest";

/** Structured report extracted from the research child's final message. */
export interface CognoscereReport {
  context: string;
  citations: CognoscereCitation[];
  kbHits: CognoscereKbHit[];
  webSources: CognoscereWebSource[];
  notesStaged: string[];
  ingested: CognoscereIngest;
  gaps: string[];
  confidence: CognoscereConfidence;
  capture: CognoscereCapture;
  /** Why the child skipped or limited its capture; set with `capture: "skipped"`. */
  reason?: string;
  /** True when `context` was recovered from the prose before the report block. */
  recoveredFromProse?: boolean;
  /** Field an off-schema context was recovered from, e.g. `capture.reusableSummary`. */
  recoveredFromField?: string;
}

/** Result of capping the context markdown. */
interface CappedContext {
  text: string;
  truncated: boolean;
  totalLines: number;
  totalBytes: number;
}
/** Coerce to a trimmed non-empty string, else undefined. */
function asString(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/** Coerce to a finite non-negative integer, else undefined. */
function asCount(raw: unknown): number | undefined {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return undefined;
  return Math.max(0, Math.trunc(raw));
}

/** Parse citations: `{citekey, title?, source?, url?}` objects or bare citekeys. */
function parseCitations(raw: unknown): CognoscereCitation[] {
  if (!Array.isArray(raw)) return [];
  const out: CognoscereCitation[] = [];
  for (const entry of raw) {
    if (typeof entry === "string") {
      const citekey = asString(entry);
      if (citekey) out.push({ citekey });
      continue;
    }
    if (typeof entry !== "object" || entry === null) continue;
    const rec = entry as Record<string, unknown>;
    const citekey = asString(rec.citekey);
    if (!citekey) continue;
    const citation: CognoscereCitation = { citekey };
    const title = asString(rec.title);
    if (title) citation.title = title;
    const source = asString(rec.source);
    if (source === "kb" || source === "web") citation.source = source;
    const url = asString(rec.url);
    if (url) citation.url = url;
    out.push(citation);
  }
  return out;
}

/** Parse kbHits: `{path?, title?}` objects or bare path strings. */
function parseKbHits(raw: unknown): CognoscereKbHit[] {
  if (!Array.isArray(raw)) return [];
  const out: CognoscereKbHit[] = [];
  for (const entry of raw) {
    if (typeof entry === "string") {
      const path = asString(entry);
      if (path) out.push({ path });
      continue;
    }
    if (typeof entry !== "object" || entry === null) continue;
    const rec = entry as Record<string, unknown>;
    const hit: CognoscereKbHit = {};
    const path = asString(rec.path);
    if (path) hit.path = path;
    const title = asString(rec.title);
    if (title) hit.title = title;
    if (hit.path || hit.title) out.push(hit);
  }
  return out;
}

/** Parse webSources: `{url, title?}` objects or bare url strings. */
function parseWebSources(raw: unknown): CognoscereWebSource[] {
  if (!Array.isArray(raw)) return [];
  const out: CognoscereWebSource[] = [];
  for (const entry of raw) {
    if (typeof entry === "string") {
      const url = asString(entry);
      if (url) out.push({ url });
      continue;
    }
    if (typeof entry !== "object" || entry === null) continue;
    const rec = entry as Record<string, unknown>;
    const url = asString(rec.url);
    if (!url) continue;
    const source: CognoscereWebSource = { url };
    const title = asString(rec.title);
    if (title) source.title = title;
    out.push(source);
  }
  return out;
}

/** Parse a string array, dropping non-string and empty entries. */
function parseStringArray(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const entry of raw) {
    const value = asString(entry);
    if (value) out.push(value);
  }
  return out;
}

/** Parse `ingested`: `{commit, created, updated, conflicts}`. */
function parseIngested(raw: unknown): CognoscereIngest {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
  const rec = raw as Record<string, unknown>;
  const ingested: CognoscereIngest = {};
  const commit = asString(rec.commit);
  if (commit) ingested.commit = commit;
  for (const key of ["created", "updated", "conflicts"] as const) {
    const count = asCount(rec[key]);
    if (count !== undefined) ingested[key] = count;
  }
  return ingested;
}

/** Parse confidence: a label or a 0..1 score; defaults to "medium". */
function parseConfidence(raw: unknown): CognoscereConfidence {
  if (typeof raw === "string") {
    const value = raw.trim().toLowerCase();
    if (value === "low" || value === "medium" || value === "high") return value;
  }
  if (typeof raw === "number" && Number.isFinite(raw)) {
    if (raw < 0.4) return "low";
    if (raw < 0.7) return "medium";
    return "high";
  }
  return "medium";
}

/** Parse capture; anything but "skipped"/"stage"/"ingest" becomes "none". */
function parseCapture(raw: unknown): CognoscereCapture {
  const value = asString(raw)?.toLowerCase();
  return value === "skipped" || value === "stage" || value === "ingest" ? value : "none";
}

/** Keys that mark a fenced JSON object as a cognoscere report block. */
const REPORT_KEYS: readonly string[] = [
  "context", "citations", "kbHits", "webSources", "notesStaged",
  "ingested", "gaps", "confidence", "capture",
];

/**
 * Accept a parsed JSON value only when it carries a report key.
 *
 * A fenced block shaped like another report (the implementer's status,
 * findings, nextSteps) carries none of these keys and is rejected, so it
 * can never be read as an empty research report.
 *
 * @param value - The JSON.parse result of one fenced block.
 * @returns The record when it names at least one report key, else undefined.
 */
function asReportCandidate(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const rec = value as Record<string, unknown>;
  return REPORT_KEYS.some((key) => key in rec) ? rec : undefined;
}

/**
 * Parse the last fenced ```json block that is a cognoscere report.
 *
 * Blocks that parse but carry no report key (for example an implementer
 * report block) are skipped, so a trailing wrong-shaped block never wins
 * over an earlier real report. Missing fields of a qualifying block still
 * fall back to their defaults.
 *
 * A child that writes its findings as prose and leaves the `context` field
 * empty loses them otherwise, so the prose before the qualifying block
 * becomes the context and `recoveredFromProse` marks the recovery.
 *
 * @param text - The research child's final assistant message.
 * @returns The typed report, or undefined when no qualifying block is present.
 */
export function parseCognoscereReport(text: string): CognoscereReport | undefined {
  const re = /```json[ \t]*\r?\n([\s\S]*?)```/gi;
  let rec: Record<string, unknown> | undefined;
  let prose = "";
  for (const match of text.matchAll(re)) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(match[1]);
    } catch {
      continue;
    }
    const candidate = asReportCandidate(parsed);
    if (candidate) {
      rec = candidate;
      prose = text.slice(0, match.index ?? 0).trim();
    }
  }
  if (rec === undefined) return undefined;

  const fieldContext = typeof rec.context === "string" ? rec.context.trim() : "";
  const recovered = fieldContext || prose ? undefined : recoverContextField(rec);
  const report: CognoscereReport = {
    context: fieldContext || prose || recovered?.text || "",
    citations: parseCitations(rec.citations),
    kbHits: parseKbHits(rec.kbHits),
    webSources: parseWebSources(rec.webSources),
    notesStaged: parseStringArray(rec.notesStaged),
    ingested: parseIngested(rec.ingested),
    gaps: parseStringArray(rec.gaps),
    confidence: parseConfidence(recoverConfidence(rec.confidence)),
    capture: parseCapture(rec.capture),
  };
  const reason = asString(rec.reason);
  if (reason) report.reason = reason;
  if (!fieldContext && prose) report.recoveredFromProse = true;
  if (recovered) report.recoveredFromField = recovered.field;
  return report;
}

/** Cut text to at most `maxBytes` UTF-8 bytes on a character boundary. */
function cutToBytes(text: string, maxBytes: number): string {
  const buf = Buffer.from(text, "utf8");
  if (buf.length <= maxBytes) return text;
  let end = maxBytes;
  let decoded = buf.subarray(0, end).toString("utf8");
  // A trailing partial sequence decodes to U+FFFD, which re-encodes larger; step back until it fits.
  while (end > 0 && Buffer.byteLength(decoded, "utf8") > maxBytes) {
    end -= 1;
    decoded = buf.subarray(0, end).toString("utf8");
  }
  return decoded;
}

/** Cap context at 120 lines and 6 KB, in that order. */
function capContext(context: string): CappedContext {
  const lines = context.split("\n");
  const totalBytes = Buffer.byteLength(context, "utf8");
  const text = cutToBytes(lines.slice(0, MAX_CONTEXT_LINES).join("\n"), MAX_CONTEXT_BYTES);
  return { text, truncated: lines.length > MAX_CONTEXT_LINES || totalBytes > MAX_CONTEXT_BYTES, totalLines: lines.length, totalBytes };
}

/** Render the evidence footer: citations, staged notes, skipped capture, ingest, gaps, confidence. */
function renderFooter(report: CognoscereReport): string {
  const lines: string[] = ["---"];
  const citations = report.citations.map((c) =>
    c.title ? `[${c.citekey}] ${c.title}` : `[${c.citekey}]`,
  );
  lines.push(`Citations: ${citations.length > 0 ? citations.join(" | ") : "none"}`);
  lines.push(
    `Notes staged: ${report.notesStaged.length > 0 ? report.notesStaged.join(", ") : "none"}`,
  );
  if (report.capture === "skipped") {
    lines.push(`Capture: skipped${report.reason ? ` — ${report.reason}` : ""}`);
  }

  const ingest = report.ingested;
  if (ingest.commit) {
    const counts: string[] = [];
    if (ingest.created !== undefined) counts.push(`created ${ingest.created}`);
    if (ingest.updated !== undefined) counts.push(`updated ${ingest.updated}`);
    if (ingest.conflicts !== undefined) counts.push(`conflicts ${ingest.conflicts}`);
    lines.push(`Ingest commit: ${ingest.commit}${counts.length > 0 ? ` (${counts.join(", ")})` : ""}`);
  } else {
    lines.push("Ingest commit: none");
  }

  lines.push(`Gaps: ${report.gaps.length > 0 ? report.gaps.join("; ") : "none"}`);
  lines.push(`Confidence: ${report.confidence}`);
  return lines.join("\n");
}

/**
 * Render the tool result the main session receives: the capped context
 * markdown (with an explicit truncation marker when cut, and a recovery
 * note when the context came from the child's prose) followed by the
 * evidence footer.
 *
 * @param report - The parsed research report.
 * @returns The tool result string.
 */
export function renderCognoscereContext(report: CognoscereReport): string {
  const capped = capContext(report.context);
  const parts: string[] = [capped.text];
  if (capped.truncated) {
    parts.push(
      `> [context truncated: kept ${Buffer.byteLength(capped.text, "utf8")} of ${capped.totalBytes} bytes and at most ${MAX_CONTEXT_LINES} of ${capped.totalLines} lines]`,
    );
  }
  if (report.citations.length === 0) {
    parts.push("> [no citations: unverified model knowledge]");
  }
  if (report.recoveredFromProse) {
    parts.push(
      "> [context recovered from the child's prose: the report block left `context` empty]",
    );
  }
  if (report.recoveredFromField) {
    parts.push(
      `> [context recovered from \`${report.recoveredFromField}\`: the report block's \`context\` was not a usable string]`,
    );
  }
  parts.push(renderFooter(report));
  return parts.join("\n\n");
}
