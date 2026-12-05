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
