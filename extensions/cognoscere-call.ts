// Prompt loading for the cognoscere research child. The child runs with
// `--append-system-prompt` carrying content/cognoscere-prompt.md, so its
// research sequence and trailing report schema reach it every time.

import { loadContent } from "./utils.ts";

/** Content file holding the research sequence and report schema. */
export const COGNOSCERE_PROMPT_FILE = "cognoscere-prompt.md";


/**
 * Load the cognoscere child system prompt from content/.
 *
 * @returns The prompt text (research sequence plus trailing report schema).
 */
export async function loadCognoscerePrompt(): Promise<string> {
  return loadContent(COGNOSCERE_PROMPT_FILE);
}

/**
 * Explain why automatic depth escalation did not run for a quick call.
 *
 * The hint only states the reason; it never tells the caller to repeat the
 * question at another depth.
 *
 * @param reason - Why escalation was skipped: `disabled` or `capped`.
 * @returns A one-line note naming the cause, appended to the quick answer.
 */
export function escalationSkippedHint(reason: "disabled" | "capped"): string {
  if (reason === "disabled") {
    return (
      "Note: automatic depth escalation is disabled " +
      "(cognoscere.autoEscalate is false in workflow.json), so this is the quick answer."
    );
  }
  return (
    "Note: automatic depth escalation was skipped because the per-phase cognoscere call cap " +
    "is spent, so this is the quick answer."
  );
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
