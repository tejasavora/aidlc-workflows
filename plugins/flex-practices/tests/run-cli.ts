// Test runner for the flex-practices command: passes the values a test injects (clock, engine, failure
// steps) to runCli. The shipped tool never reads them from the environment; only this file does.

import { runCli } from "../tools/flex-practices.ts";

const now = process.env.FLEX_PRACTICES_NOW === undefined ? undefined : Date.parse(process.env.FLEX_PRACTICES_NOW);
process.exitCode = runCli(process.argv.slice(2), {
  now: now === undefined || Number.isNaN(now) ? undefined : now,
  engine: process.env.FLEX_PRACTICES_ENGINE,
  failAt: process.env.FLEX_PRACTICES_FAIL_AT,
  crashAt: process.env.FLEX_PRACTICES_CRASH_AT,
  touchAt: process.env.FLEX_PRACTICES_TOUCH_AT,
});
