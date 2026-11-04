#!/usr/bin/env bun
// aidlc-corners.ts — corner inventory + uncertainty-driven ask budget (SPIKE).
//
// Design: aidlc-platform docs/design/closing-the-corners §1–§2. Evaluation and
// pre-registered criteria: docs/spikes/corner-inventory/README.md.
//
// Usage:
//   bun core/tools/aidlc-corners.ts inventory <input> [--out FILE] [--registry F] [--config F]
//                                             [--library F] [--profile F] [--judge F] [--components F]
//   bun core/tools/aidlc-corners.ts plan <input> --lane express|feature|enterprise [--out FILE] [...same]
//   bun core/tools/aidlc-corners.ts asks <intent-dir> [--out FILE]
//   bun core/tools/aidlc-corners.ts validate [--registry F]
//
// <input> is a file (markdown, text, or project-description.json) or an intent
// directory (every markdown file under it, engine dot-dirs and audit excluded).
// Deterministic: the same input, registry and config always give byte-identical
// JSON. The only non-deterministic step — an LLM judging ambiguity or extracting
// components — enters through --judge / --components as a RECORDED file.

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { recordedExtractor, structuralExtractor } from "./corners/extract.ts";
import { buildInventory, readInput, validateRegistry } from "./corners/inventory.ts";
import { planAsks } from "./corners/planner.ts";
import { readRunAsks } from "./corners/runs.ts";
import { nullJudge, recordedJudge } from "./corners/score.ts";
import type { CornerLibraryEntry, CornersConfig, Lane, Registry, TeamProfile } from "./corners/types.ts";

const HERE = dirname(new URL(import.meta.url).pathname);
export const DEFAULT_REGISTRY = join(HERE, "corners", "registry.json");
export const DEFAULT_CONFIG = join(HERE, "corners", "config.json");

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

function loadJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, "utf8")) as T;
}

/** Stable JSON: object keys in insertion order (our builders insert deterministically), 2-space indent, trailing newline. */
export function stableJson(v: unknown): string {
  return `${JSON.stringify(v, null, 2)}\n`;
}

function emit(out: string | undefined, body: string): void {
  if (out) writeFileSync(out, body);
  else process.stdout.write(body);
}

export function main(argv: string[]): number {
  const [cmd, target, ...rest] = argv;
  const args = [target ?? "", ...rest];
  const registryPath = flag(args, "--registry") ?? DEFAULT_REGISTRY;
  const configPath = flag(args, "--config") ?? DEFAULT_CONFIG;
  const out = flag(args, "--out");

  if (cmd === "validate") {
    const problems = validateRegistry(loadJson<Registry>(registryPath));
    for (const p of problems) process.stderr.write(`${p}\n`);
    process.stdout.write(problems.length === 0 ? "registry OK\n" : `${problems.length} problem(s)\n`);
    return problems.length === 0 ? 0 : 1;
  }
  if (cmd === "asks") {
    if (!target) return usage();
    emit(out, stableJson(readRunAsks(target)));
    return 0;
  }
  if (cmd === "inventory" || cmd === "plan") {
    if (!target) return usage();
    const registry = loadJson<Registry>(registryPath);
    const config = loadJson<CornersConfig>(configPath);
    const libraryPath = flag(args, "--library");
    const profilePath = flag(args, "--profile");
    const judgePath = flag(args, "--judge");
    const componentsPath = flag(args, "--components");
    const inv = buildInventory(readInput(target), {
      registry,
      config,
      extractor: componentsPath ? recordedExtractor(componentsPath) : structuralExtractor,
      judge: judgePath ? recordedJudge(judgePath) : nullJudge,
      library: libraryPath ? loadJson<CornerLibraryEntry[]>(libraryPath) : [],
      profile: profilePath ? loadJson<TeamProfile>(profilePath) : undefined,
      inputName: flag(args, "--name") ?? target.split("/").filter(Boolean).slice(-2).join("/"),
    });
    if (cmd === "inventory") {
      emit(out, stableJson(inv));
      return 0;
    }
    const lane = (flag(args, "--lane") ?? "feature") as Lane;
    if (!config.lanes[lane]) {
      process.stderr.write(`unknown lane: ${lane}\n`);
      return 2;
    }
    emit(out, stableJson(planAsks(inv, lane, config)));
    return 0;
  }
  return usage();
}

function usage(): number {
  process.stderr.write("usage: aidlc-corners.ts inventory|plan|asks|validate <input> [--lane L] [--out FILE]\n");
  return 2;
}

// exitCode, not exit(): exit() can cut off a large piped stdout before it flushes
if (import.meta.main) process.exitCode = main(process.argv.slice(2));
