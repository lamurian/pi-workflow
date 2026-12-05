// Recovery helpers for off-schema cognoscere reports: a child that missed
// the report schema may emit `context`/`confidence` as objects, hiding the
// findings in `capture.reusableSummary` or the score in `confidence.overall`.

/** Coerce to a trimmed non-empty string, else undefined. */
function asNonEmptyString(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * Recover the context text from the fields an off-schema report may carry.
 *
 * Tries top-level `summary`, then top-level `answer`, then
 * `capture.reusableSummary` (only when `capture` is an object), returning
 * the first non-empty trimmed string together with the field name that
 * supplied it.
 *
 * @param rec - The parsed report block record.
 * @returns The recovered text and its source field, or undefined when none.
 */
export function recoverContextField(
  rec: Record<string, unknown>,
): { text: string; field: string } | undefined {
  const summary = asNonEmptyString(rec.summary);
  if (summary) return { text: summary, field: "summary" };

  const answer = asNonEmptyString(rec.answer);
  if (answer) return { text: answer, field: "answer" };

  const capture = rec.capture;
  if (typeof capture === "object" && capture !== null && !Array.isArray(capture)) {
    const reusable = asNonEmptyString((capture as Record<string, unknown>).reusableSummary);
    if (reusable) return { text: reusable, field: "capture.reusableSummary" };
  }
  return undefined;
}

/**
 * Unwrap a numeric `overall` score from an off-schema confidence object.
 *
 * @param raw - The raw `confidence` value from the report block.
 * @returns `raw.overall` when raw is an object with a finite numeric
 *   `overall`, otherwise `raw` unchanged.
 */
export function recoverConfidence(raw: unknown): unknown {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return raw;
  const overall = (raw as Record<string, unknown>).overall;
  return typeof overall === "number" && Number.isFinite(overall) ? overall : raw;
}
