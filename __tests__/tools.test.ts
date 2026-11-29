import { describe, it } from "vitest";
import assert from "node:assert/strict";
import * as toolsModule from "../extensions/tools.ts";
import { KB_WRITE_TOOLS, PROJECT_WRITE_TOOLS } from "../extensions/tools.ts";

// ═══════════════════════════════════════════════════════════════════════════════
// PROJECT_WRITE_TOOLS
// ═══════════════════════════════════════════════════════════════════════════════

describe("PROJECT_WRITE_TOOLS", () => {
  it("lists exactly write, edit, commit_changes and run_precommit_check", () => {
    assert.deepEqual(
      [...PROJECT_WRITE_TOOLS],
      ["write", "edit", "commit_changes", "run_precommit_check"],
      "project write group must hold exactly the four project writers",
    );
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// KB_WRITE_TOOLS
// ═══════════════════════════════════════════════════════════════════════════════

describe("KB_WRITE_TOOLS", () => {
  it("lists exactly the five live paradocs write tools", () => {
    assert.deepEqual(
      [...KB_WRITE_TOOLS],
      [
        "stage_para_docs",
        "ingest_para_outbox",
        "validate_frontmatter",
        "check_frontmatter",
        "standardize_frontmatter",
      ],
      "KB write group must hold exactly the live paradocs writers",
    );
  });

  it("no longer lists the retired paradocs mutators", () => {
    for (const name of [
      "create_para_doc",
      "update_para_doc",
      "batch_create_para_docs",
      "expand_bullet_points",
    ]) {
      assert.ok(!KB_WRITE_TOOLS.includes(name), `${name} no longer exists`);
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// Group shape
// ═══════════════════════════════════════════════════════════════════════════════

describe("gate groups", () => {
  it("shares no tool name between the two groups", () => {
    const overlap = PROJECT_WRITE_TOOLS.filter((name) => KB_WRITE_TOOLS.includes(name));
    assert.deepEqual(overlap, [], "the groups must be disjoint");
  });

  it("no longer exports DISCUSS_BLOCKED_TOOLS", () => {
    const mod = toolsModule as unknown as Record<string, unknown>;
    assert.equal(mod["DISCUSS_BLOCKED_TOOLS"], undefined);
  });

  it("exports both groups as flat lists of tool names", () => {
    for (const group of [PROJECT_WRITE_TOOLS, KB_WRITE_TOOLS]) {
      assert.ok(Array.isArray(group));
      for (const name of group) {
        assert.equal(typeof name, "string");
      }
    }
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// Tool-removal machinery removed (T1)
// ═══════════════════════════════════════════════════════════════════════════════

describe("tool-removal machinery removed", () => {
  it("no longer exports applyDiscussTools, restoreTools, or resetToolsState", () => {
    const mod = toolsModule as unknown as Record<string, unknown>;
    assert.equal(mod["applyDiscussTools"], undefined);
    assert.equal(mod["restoreTools"], undefined);
    assert.equal(mod["resetToolsState"], undefined);
  });
});
