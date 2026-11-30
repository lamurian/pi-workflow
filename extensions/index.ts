import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { isToolCallEventType } from "@earendil-works/pi-coding-agent";
import { loadState, updateUi } from "./state.ts";
import {
  toggleWidgetVisible,
  resetWidgetVisibility,
} from "./widget-visibility.ts";
import { KB_WRITE_TOOLS, PROJECT_WRITE_TOOLS } from "./tools.ts";
import { buildPhasePrompt } from "./prompt.ts";
import { runDiscussion } from "./discuss.ts";
import { runImplement } from "./implement.ts";
import {
  registerMarkTaskDoneTool,
  registerCompleteImplementationTool,
  registerImplementerActivityRenderer,
} from "./implement-tools.ts";
import { runApprove, runSteer, cleanupOrchestration } from "./hitl-pause.ts";
import { runFinalize, registerSaveTaskTool } from "./finalize.ts";
import { registerPrecommitCheckTool } from "./precommit-check.ts";
import { registerCommitTool } from "./commit-tool.ts";
import { registerCommitCommand, guardBashGitCommit } from "./commit-command.ts";
import { registerExploreCommand, registerExploreTool } from "./explore.ts";
import { cognoscereGateReason, registerCognoscereTool } from "./cognoscere-tool.ts";
import { registerWorkflowConfigTool } from "./workflow-config-tool.ts";
import { getSkillsDir } from "./utils.ts";
import { setupAutocomplete } from "./autocomplete.ts";
import { handlePreCompact, handlePostCompact } from "./compaction.ts";

export default function (pi: ExtensionAPI): void {
  pi.on("resources_discover", async () => {
    return { skillPaths: [getSkillsDir()] };
  });

  pi.on("session_start", async (_event, ctx) => {
    resetWidgetVisibility();
    const state = loadState(ctx);
    updateUi(state, ctx);
    setupAutocomplete(ctx, ctx.cwd);
  });

  pi.on("session_before_compact", async (event, ctx) => {
    const result = await handlePreCompact(event, ctx);
    if (result) return result;
  });

  pi.on("session_compact", async (event, ctx) => {
    await handlePostCompact(event, ctx);
  });

  // Session shutdown aborts and kills any live implementer child, clears
  // the pause window, and unregisters the input handler so a dying session
  // never leaves an orphaned subprocess steering nobody.
  pi.on("session_shutdown", async () => {
    await cleanupOrchestration(500);
  });

  pi.on("before_agent_start", async (event, ctx) => {
    const currentState = loadState(ctx);

    if (!currentState || currentState.phase === "idle") {
      return;
    }

    const phasePrompt = await buildPhasePrompt(currentState.phase);
    const topic = currentState.specText
      ? `\n\nTopic: ${currentState.specText}`
      : "";

    return {
      systemPrompt: `${event.systemPrompt}\n\n${phasePrompt}${topic}`,
    };
  });

  registerExploreCommand(pi);
  registerExploreTool(pi);
  registerCognoscereTool(pi);

  registerSaveTaskTool(pi);
  registerMarkTaskDoneTool(pi);
  registerCompleteImplementationTool(pi);
  registerPrecommitCheckTool(pi);
  registerCommitTool(pi);
  registerCommitCommand(pi);
  registerWorkflowConfigTool(pi);

  // Zero-token activity relay rendering (T2). Fire-and-forget: degrades to
  // unrendered (but persisted) entries when pi-tui is not resolvable.
  void registerImplementerActivityRenderer(pi);

  // ── Phase-based tool gate ──────────────────────────────────
  // discussing/finalizing: project files are read-only, but knowledge-base
  // capture stays allowed. implementing: no knowledge-base writes.
  // Tools stay in the active set so the model gets an explanation instead
  // of "tool not found".
  pi.on("tool_call", async (event, ctx) => {
    // T8: bash git-commit guardrail — runs in every phase, before the
    // phase gate, so `git commit` only ever lands via commit_changes.
    const commitBlock = guardBashGitCommit(event);
    if (commitBlock) return commitBlock;

    const currentState = loadState(ctx);
    if (!currentState) return;
    const phase = currentState.phase;

    if (event.toolName === "cognoscere") {
      const gateReason = cognoscereGateReason(phase);
      if (gateReason) return { block: true, reason: gateReason };
      return;
    }

    if (phase === "discussing" || phase === "finalizing") {
      const isProjectWrite =
        isToolCallEventType("write", event) ||
        isToolCallEventType("edit", event) ||
        PROJECT_WRITE_TOOLS.includes(event.toolName);
      if (!isProjectWrite) return;

      const userCommand = phase === "discussing" ? "/finalize" : "/implement";
      return {
        block: true,
        reason:
          `Project files are read-only in the '${phase}' phase: write, edit and commit tools are gated. ` +
          `Knowledge-base capture is allowed — use stage_para_docs, then ingest_para_outbox. ` +
          `Wait for the user to run ${userCommand}.`,
      };
    }

    if (phase === "implementing" && KB_WRITE_TOOLS.includes(event.toolName)) {
      return {
        block: true,
        reason:
          `The 'implementing' phase does not write to the knowledge base. ` +
          `KB writes belong to planning — run /discuss. ` +
          `After the contract is done, run /para-ingest to land staged captures manually.`,
      };
    }
  });

  // ── /discuss ───────────────────────────────────────────────
  pi.registerCommand("discuss", {
    description:
      "Discuss an issue, bug, chore, or small fix with the engineer. " +
      "Usage: /discuss <topic>",
    handler: async (args, ctx) => {
      await runDiscussion(args, pi, ctx);
    },
  });

  // ── /finalize ──────────────────────────────────────────────
  pi.registerCommand("finalize", {
    description:
      "Draft the task contract from the discussion. " +
      "Valid only after /discuss. Usage: /finalize [note]",
    handler: async (args, ctx) => {
      await runFinalize(args, pi, ctx);
    },
  });

  // ── /implement ─────────────────────────────────────────────
  pi.registerCommand("implement", {
    description:
      "TDD implementation of the task contract. " +
      "Valid only after /finalize. Usage: /implement [note]",
    handler: async (args, ctx) => {
      await runImplement(args, pi, ctx);
    },
  });

  // ── /approve ──────────────────────────────────────────────
  pi.registerCommand("approve", {
    description:
      "Approve the manual behavior under verification and commit it. " +
      "Only valid during a manual verification pause.",
    handler: async (_args, ctx) => {
      runApprove(pi, ctx);
    },
  });

  // ── /steer ────────────────────────────────────────────────
  pi.registerCommand("steer", {
    description:
      "Forward feedback to the implementer subprocess. " +
      "Only valid during a manual verification pause. Usage: /steer <message>",
    handler: async (args, ctx) => {
      runSteer(args, pi, ctx);
    },
  });

  // ── /task ──────────────────────────────────────────────────
  pi.registerCommand("task", {
    description: "Show/hide the workflow widget. Usage: /task",
    handler: async (_args, ctx) => {
      toggleWidgetVisible();
      updateUi(loadState(ctx), ctx);
    },
  });
}
