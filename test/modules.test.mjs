// Every part of the app loads (catches a typo in a file the other tests don't touch).
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";

test("every server module loads", async () => {
  for (const m of ["engine", "index", "media", "listen", "whisper", "look", "util", "analysis"]) assert.ok(await import(`../server/${m}.mjs`));
});
test("the window's scripts parse", () => {
  for (const f of ["app.js", "swarm.js", "config.js"]) execFileSync(process.execPath, ["--check", new URL(`../app/${f}`, import.meta.url).pathname]);
  assert.ok(fs.existsSync(new URL("../app/index.html", import.meta.url)));
});
