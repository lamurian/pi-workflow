// Prompt loading for the cognoscere research child. The child runs with
// `--append-system-prompt` carrying content/cognoscere-prompt.md, so its
// research sequence and trailing report schema reach it every time.

import { loadContent } from "./utils.ts";
import type { CognoscereJobResult } from "./cognoscere-runner.ts";

/** Content file holding the research sequence and report schema. */
export const COGNOSCERE_PROMPT_FILE = "cognoscere-prompt.md";

/** Hint appended when a `quick` (knowledge-base only) call came back weak. */
export const QUICK_DEPTH_HINT =
  'Hint: depth "quick" searches the knowledge base only (offline, no web fallback). ' +
  'Re-run with depth: "standard" to allow web research and citations.';

/**
 * Load the cognoscere child system prompt from content/.
 *
 * @returns The prompt text (research sequence plus trailing report schema).
 */
export async function loadCognoscerePrompt(): Promise<string> {
  return loadContent(COGNOSCERE_PROMPT_FILE);
}

/**
 * Suggest a `standard` re-run after a weak `quick` call.
 *
 * `quick` depth is KB-only and offline, so a failure or a report without
 * citations may just mean the knowledge base had nothing; `standard` adds web
 * research and citations.
 *
 * @param result - The finished research job result.
 * @returns The hint when the job was quick and weak, otherwise undefined.
 */
export function quickDepthHint(result: CognoscereJobResult): string | undefined {
  if (result.depth !== "quick") return undefined;
  const citations = result.report?.citations?.length ?? 0;
  if (!result.ok || citations === 0) return QUICK_DEPTH_HINT;
  return undefined;
}

/**
 * Resolve the model the research child runs on.
 *
 * The configured `cognoscere.model` wins over the parent session's model, so
 * a project can pin a cheaper or larger model without affecting the parent.
 *
 * @param configModel     - `cognoscere.model` from workflow.json, if set.
 * @param sessionModelRef - Parent session model as `provider/id`, if any.
 * @returns The model ref to pass to the child, or undefined for the default.
 */
export function resolveCognoscereModelRef(
  configModel: string | undefined,
  sessionModelRef: string | undefined,
): string | undefined {
  const configured = configModel?.trim() ?? "";
  if (configured !== "") return configured;
  const session = sessionModelRef?.trim() ?? "";
  return session !== "" ? session : undefined;
}
