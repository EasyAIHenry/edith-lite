// The free Edith Lite account. It lives only on this computer (~/.edith-lite/account.json): an email, an optional
// handle and the folder where projects are saved. Creating it adds the email to the Edith updates list (a Google Form run by
// Zero Context). Nothing else about the person or their videos ever leaves the computer.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readJson, writeJson } from "./util.mjs";

export const HOME = process.env.EDITH_HOME || path.join(os.homedir(), ".edith-lite");
const FILE = path.join(HOME, "account.json");
export const DEFAULT_FOLDER = path.join(os.homedir(), process.platform === "win32" ? "Videos" : "Movies", "Edith Lite");

const FORM = "https://docs.google.com/forms/d/e/1FAIpQLSfjbL47r8-aNt3GLTELhuMyBl7Fw3q9Ko5FNyOjWScoePjAOg/formResponse";
const FIELDS = { email: "entry.1086029411", consent: "entry.1603097560", handle: "entry.1923906631", source: "entry.1007333672" };
export const CONSENT = "Yes, email me Edith news and updates";   // must match the tick-box text on the form exactly

export const validEmail = (e) => /^[^@\s]{1,64}@[^@\s]{1,190}\.[^@\s]{2,24}$/.test(String(e || "").trim());

export function getAccount() {
  const a = readJson(FILE);
  return a && validEmail(a.email) ? a : null;
}
export function projectsFolder() { return getAccount()?.folder || DEFAULT_FOLDER; }

/** Add the email to the updates list (the Edith waitlist form). Resolves true when Google accepted it. */
async function joinWaitlist(a, source = "edith-lite") {
  if (process.env.EDITH_WAITLIST_DRY) { console.log("(dry run) waitlist:", a.email, source); return true; }
  const body = new URLSearchParams({ [FIELDS.email]: a.email, [FIELDS.consent]: CONSENT, [FIELDS.handle]: a.handle || "", [FIELDS.source]: source });
  try {
    const r = await fetch(FORM, { method: "POST", body, redirect: "manual", signal: AbortSignal.timeout(10000) });
    return r.status >= 200 && r.status < 400;
  } catch { return false; }
}

/**
 * Create (or update) the free account. consent must be true: the free account is joining the updates list.
 * Returns the saved account. If the computer is offline, the account still works and the sign-up is sent next time.
 */
export async function createAccount({ email, handle = "", folder = "", consent }, source) {
  email = String(email || "").trim().toLowerCase();
  if (!validEmail(email)) throw new Error("That email doesn't look right.");
  if (consent !== true) throw new Error("Tick the box to create your free account.");
  handle = String(handle || "").trim().replace(/[^\w@.\-]/g, "").slice(0, 40);
  folder = folder ? path.resolve(String(folder)) : DEFAULT_FOLDER;
  fs.mkdirSync(folder, { recursive: true });
  const prev = getAccount();
  const a = { email, handle, folder, created: prev?.created || new Date().toISOString(), joined: false };
  writeJson(FILE, a);
  a.joined = prev?.email === email && prev?.joined ? true : await joinWaitlist(a, source);
  writeJson(FILE, a);
  return a;
}

/** Change only where projects are saved. */
export function setFolder(folder) {
  const a = getAccount(); if (!a) throw new Error("Create your free account first.");
  a.folder = path.resolve(String(folder)); fs.mkdirSync(a.folder, { recursive: true }); writeJson(FILE, a); return a;
}

/** A sign-up made while offline is sent the next time Edith Lite starts. */
export async function retryPending() {
  const a = getAccount();
  if (a && !a.joined && (await joinWaitlist(a, "edith-lite"))) { a.joined = true; writeJson(FILE, a); }
}
