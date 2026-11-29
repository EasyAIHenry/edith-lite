// The free account: stays on this computer, needs a real email and the tick. Runs in a throwaway home, never sends anything.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "edith-acct-"));
process.env.EDITH_HOME = home; process.env.EDITH_WAITLIST_DRY = "1";
const A = await import("../server/account.mjs");

test("no account at first", () => assert.equal(A.getAccount(), null));
test("needs a real email and the tick", async () => {
  await assert.rejects(A.createAccount({ email: "nope", consent: true }), /email/);
  await assert.rejects(A.createAccount({ email: "a@b.co", consent: false }), /Tick/);
  assert.equal(A.getAccount(), null);
});
test("creates the account on this computer, in the chosen folder", async () => {
  const folder = path.join(home, "My projects");
  const a = await A.createAccount({ email: " Me@Example.COM ", handle: "@me!", folder, consent: true });
  assert.equal(a.email, "me@example.com"); assert.equal(a.handle, "@me"); assert.equal(a.joined, true);
  assert.equal(A.projectsFolder(), folder); assert.ok(fs.existsSync(folder));
  assert.ok(fs.existsSync(path.join(home, "account.json")));
});
test.after(() => fs.rmSync(home, { recursive: true, force: true }));
