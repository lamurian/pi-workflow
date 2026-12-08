import type { CognoscereDepth } from "./cognoscere-args.ts";
import type { CognoscereJobResult } from "./cognoscere-runner.ts";

/**
 * Decide whether a research job's result warrants a re-run at greater depth.
 *
 * Only quick jobs escalate, and only when the quick run failed, produced no
 * citations, found no knowledge-base hits, or reported low confidence.
 *
 * @param result - The outcome of the completed research job.
 * @returns True when the quick result should be re-run at standard depth.
 */
export function needsDepthEscalation(result: CognoscereJobResult): boolean {
  if (result.depth !== "quick") return false;
  if (!result.ok) return true;
  const report = result.report;
  if (!report) return true;
  return report.citations.length === 0
    || report.kbHits.length === 0
    || report.confidence === "low";
}

/**
 * Resolve the depth to escalate to, never exceeding standard.
 *
 * @param depth - The caller's requested depth.
 * @returns "standard" for a quick request, otherwise the unchanged depth.
 */
export function escalationDepth(depth: CognoscereDepth): CognoscereDepth {
  return depth === "quick" ? "standard" : depth;
}
