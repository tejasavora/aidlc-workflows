import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  composePluginFixture,
  validatePluginContent,
} from "../../../tests/harness/plugin-kit.ts";

const pluginRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

test("plugin-v0-prototype content is valid", () => {
  expect(validatePluginContent(pluginRoot)).toEqual([]);
});

test("plugin-v0-prototype composes into a Claude install", () => {
  const fixture = composePluginFixture({ plugin: "v0-prototype", harness: "claude" });
  const tools = join(fixture.projectDir, ".claude", "tools", "data");
  const graph = JSON.parse(readFileSync(join(tools, "stage-graph.json"), "utf-8")) as Array<{
    slug?: string;
    phase?: string;
    requires_stage?: string[];
  }>;
  const stage = graph.find((s) => s.slug === "v0-prototype-clickable");
  expect(stage?.phase).toBe("ideation");
  expect(stage?.requires_stage).toContain("rough-mockups");

  const stages = join(fixture.projectDir, ".claude", "aidlc-common", "stages");
  const ra = readFileSync(join(stages, "inception", "requirements-analysis.md"), "utf-8");
  expect(ra).toContain("Step 1b (v0-prototype): Read the Prototype Findings");
  expect(ra).toContain("v0-prototype-findings");
  const rm = readFileSync(join(stages, "inception", "refined-mockups.md"), "utf-8");
  expect(rm).toContain("Step 1b (v0-prototype): Start From the Clickable Prototype");
});
