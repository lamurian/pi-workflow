/**
 * Tools that write to the project tree or git history.
 *
 * Allowed while the workflow is "implementing"; blocked by the `tool_call`
 * handler during "discussing" and "finalizing", where project files are
 * read-only. The tools stay visible in the active set — the gate blocks
 * attempts with a phase-aware message instead of hiding the tools, so the
 * model gets an explanation rather than a confusing "tool not found".
 */
export const PROJECT_WRITE_TOOLS: readonly string[] = [
  "write",
  "edit",
  "commit_changes",
  "run_precommit_check",
];

/**
 * Tools that write to the PARA knowledge base (paradocs extension).
 *
 * Allowed while the workflow is "discussing" or "finalizing" — knowledge
 * learned or confirmed during discussion and contract drafting belongs in the
 * KB — and blocked while "implementing", where the contract is already frozen
 * and a manual `/para-ingest` covers the rare late write.
 */
export const KB_WRITE_TOOLS: readonly string[] = [
  "stage_para_docs",
  "ingest_para_outbox",
  "validate_frontmatter",
  "check_frontmatter",
  "standardize_frontmatter",
];
