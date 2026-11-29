// Run with: npm test.  Invented content only: no real footage is needed.
import test from "node:test";
import assert from "node:assert/strict";
import * as A from "../server/analysis.mjs";
import { safeName, inside } from "../server/util.mjs";

/** Build atoms + words from a script: each string is one phrase, said at 3 words a second, `gap` seconds apart. */
function say(phrases, gaps = 0.5) {
  const atoms = [], words = []; let t = 1;
  phrases.forEach((p, i) => {
    const ws = p.split(" "), dur = ws.length / 3;
    atoms.push({ id: i, t0: +t.toFixed(3), t1: +(t + dur).toFixed(3), peak: -15 });
    ws.forEach((w, k) => words.push({ w, t0: t + (k / ws.length) * dur, t1: t + ((k + 1) / ws.length) * dur, p: 1, atom: i }));
    t += dur + (Array.isArray(gaps) ? gaps[i] ?? 0.5 : gaps);
  });
  A.attach(words, atoms);
  A.markCuts(atoms, words);
  return { atoms, words, total: t + 1 };
}
const cutIds = (atoms) => atoms.filter((a) => a.auto).map((a) => a.id);

test("finds speech between silences", () => {
  const db = new Float32Array(600).fill(-60);
  for (let i = 100; i < 200; i++) db[i] = -20;
  for (let i = 350; i < 500; i++) db[i] = -18;
  const atoms = A.findAtoms(db, A.levelStats(db));
  assert.equal(atoms.length, 2);
  assert.ok(Math.abs(atoms[0].t0 - 1.0) < 0.05 && Math.abs(atoms[1].t0 - 3.5) < 0.05);
});

test("a false start is dropped and the full line kept", () => {
  const { atoms } = say(["So Claude can", "So Claude can edit your videos for you now."]);
  assert.deepEqual(cutIds(atoms), [0]);
  assert.equal(atoms[0].auto.kind, "false start");
});

test("a line said three times keeps only the last read", () => {
  const { atoms } = say(["To install it, one command.", "To install it, one command.", "To install it, one command.", "Then give it permission."], 2);
  assert.deepEqual(cutIds(atoms), [0, 1]);
});

test("'one more time' drops itself and the line before it", () => {
  const { atoms } = say(["It works through your iPhone and the app.", "Sorry, one more time.", "It works through Apple's iPhone mirroring.", "Then you set it up."], 1.5);
  assert.deepEqual(cutIds(atoms), [0, 1]);
  assert.equal(atoms[1].auto.kind, "retake");
});

test("a reworded second go at an opening is caught after a real stop, and the last one stays", () => {
  const { atoms } = say([
    "Guys, now Claude can control your iPhone.", "That's crazy.", "It can tap, it can swipe, and it can reply on messages like any phone.",
    "Guys, Claude can now control your iPhone.", "It can type, it can swipe, and it can text for you like a normal phone.",
    "So it can answer your messages.",
  ], [0.4, 0.3, 3, 0.4, 2.5, 0]);
  assert.deepEqual(cutIds(atoms), [0, 1, 2]);
});

test("a script read twice from the top keeps only the second read", () => {
  const read = ["Today I want to show you three editing tricks.", "The first trick is cutting on the breath.", "The second trick is a punch in on every cut.", "The third trick is captions that follow the voice.", "Try them on your next video."];
  const { atoms } = say([...read, "Okay, one more time from the top.", ...read], [0.5, 0.5, 0.5, 0.5, 2, 2, 0.5, 0.5, 0.5, 0.5, 0]);
  assert.deepEqual(cutIds(atoms), [0, 1, 2, 3, 4, 5]);
});

test("real lines are not mistaken for retake talk or fillers", () => {
  for (const script of [
    ["The first thing I want to say is sorry.", "Editing used to take me all night."],
    ["Then tell the customer you are sorry.", "They will remember that."],
    ["This effect is called the jump cut.", "You see it everywhere."],
    ["Run the test again.", "It should pass now."],
    ["I only say this one more time in the whole video because it matters so much to me.", "Back up your footage."],
    ["Is that okay?", "Yes, it is."],
  ]) assert.deepEqual(cutIds(say(script, 0.6).atoms), [], script.join(" / "));
});

test("a line said on purpose at the start and the end is kept both times, and flagged", () => {
  const { atoms } = say(["Comment EDIT and I will send you the steps.", "It takes two minutes to set up.", "You need a Mac for it.", "Comment EDIT and I will send you the steps."], [0.6, 0.6, 2.5, 0]);
  assert.deepEqual(cutIds(atoms), []);
  assert.ok(atoms[0].flag);
});

test("a full line followed by an unfinished repeat keeps the full line", () => {
  const { atoms } = say(["This is the best free editor for creators.", "This is the best free", "Anyway, let us look at the timeline."], [1.4, 1.2, 0]);
  assert.deepEqual(cutIds(atoms), [1]);
});

test("'one more time' does not take earlier, different lines with it", () => {
  const { atoms } = say(["This app is free.", "It cuts your mistakes for you.", "It also adds captions to the video.", "Sorry, one more time.", "It also adds captions to your video.", "And that is the whole idea."], [0.6, 0.6, 1.2, 1.2, 0.6, 0]);
  assert.deepEqual(cutIds(atoms), [2, 3]);
});

test("two different lines built the same way are NOT treated as a retake", () => {
  for (const pair of [
    ["You can use it to edit your podcast.", "You can use it to edit your reels.", "You can use it to edit your course videos."],
    ["The basic plan costs 10 dollars a month.", "The pro plan costs 12 dollars a month."],
    ["It is fast.", "It is cheap.", "It is yours."],
    ["It can read your email.", "It can read your calendar."],
    ["You can use it to write your emails.", "You can use it to write your posts."],
    ["It can tap.", "It can swipe.", "It can type."],
    ["Step one, open the app and sign in.", "Step two, open the settings and sign out."],
  ]) assert.deepEqual(cutIds(say(pair, 0.6).atoms), [], pair.join(" / "));
});

test("speech-to-text spelling a name two ways does not hide a repeat", () => {
  const { atoms } = say(["It's called MirroMCP.", "It's called Mirroir MCP.", "It works on your Mac."], 2);
  assert.deepEqual(cutIds(atoms), [0]);
});

test("the edit: cuts sit in silence, parts never overlap, lengths add up", () => {
  const { atoms, words, total } = say(["Hello there everyone.", "Hello there everyone.", "This is the second line of the video.", "And this is the last line."], [2, 0.2, 1.5, 0]);
  const edit = A.buildEdit(atoms, words, { fps: 25, total, pacing: "tight" });
  assert.equal(edit.frames, edit.segments.reduce((n, s) => n + s.f1 - s.f0, 0));
  for (let i = 1; i < edit.segments.length; i++) assert.ok(edit.segments[i].f0 >= edit.segments[i - 1].f1);
  for (const s of edit.segments) for (const a of atoms) {
    const f0 = Math.round(a.t0 * 25), f1 = Math.round(a.t1 * 25);
    assert.ok(!(s.f0 > f0 && s.f0 < f1) && !(s.f1 > f0 && s.f1 < f1), "a cut point fell inside a phrase");
  }
  assert.ok(edit.duration < total - 3);
  assert.equal(A.rawToEdit(edit.segments, 25, atoms[0].t0 + 0.1), null);          // the first read is gone
  assert.ok(A.rawToEdit(edit.segments, 25, atoms[1].t0 + 0.1) < 0.5);              // the second read opens the edit
});

test("your own choice beats the automatic one", () => {
  const { atoms, words, total } = say(["Hello there everyone.", "Hello there everyone.", "Goodbye."], 2);
  const auto = A.buildEdit(atoms, words, { fps: 25, total, pacing: "tight" });
  const mine = A.buildEdit(atoms, words, { fps: 25, total, pacing: "tight", decisions: { 0: "keep", 2: "cut" } });
  assert.ok(mine.segments.some((s) => s.atoms.includes(0)) && !mine.segments.some((s) => s.atoms.includes(2)));
  assert.ok(auto.segments.some((s) => s.atoms.includes(2)) && !auto.segments.some((s) => s.atoms.includes(0)));
});

test("a word that ends a sentence is not left at the start of the next phrase", () => {
  const atoms = [{ id: 0, t0: 1, t1: 1.8, peak: -15 }, { id: 1, t0: 2.2, t1: 4, peak: -15 }];
  const words = [{ w: "Sorry,", t0: 1.0 }, { w: "one", t0: 1.3 }, { w: "more", t0: 1.55 }, { w: "time.", t0: 2.21 }, { w: "It", t0: 2.4 }, { w: "works.", t0: 2.7 }].map((w) => ({ ...w, t1: w.t0 + 0.2, p: 1 }));
  A.placeWords(words, atoms);
  assert.equal(atoms[0].text, "Sorry, one more time.");
  assert.equal(atoms[1].text, "It works.");
});

test("file names and folders can't escape the project", () => {
  assert.equal(safeName("../../etc/passwd"), ".. .. etc passwd".replace(/^\.+/, "").trim());
  assert.ok(!safeName("a/b\\c:d").match(/[\/\\:]/));
  assert.ok(inside("/a/b", "/a/b/c.mp4") && !inside("/a/b", "/a/b/../c.mp4") && !inside("/a/b", "/a/bc/d"));
});

test("Lite: a whole read restarted from the top replaces the old read", () => {
  const first = ["Guys, my phone can now be run by Claude.", "It types and swipes for you.", "The app is called Mirror and it is free.", "You need a Mac with the latest system."];
  const second = ["Guys, Claude can now run your phone.", "It can type, swipe and tap for you.", "This app is called Mirror, and it costs nothing.", "You will need a Mac on the latest system."];
  const { atoms, words } = say([...first, "Okay, one more time from the top.", ...second], [0.5, 0.5, 0.5, 1.5, 1.5, 0.5, 0.5, 0.5]);
  const n = A.restartCuts(atoms, words);
  assert.equal(n, 4);
  assert.deepEqual(cutIds(atoms), [0, 1, 2, 3, 4]);
});

test("Lite: a restart that stops early keeps the old read", () => {
  const first = ["Guys, my phone can now be run by Claude.", "It types and swipes for you.", "The app is called Mirror and it is free.", "You need a Mac with the latest system."];
  const { atoms, words } = say([...first, "Okay, from the top.", "Guys, Claude can now run your phone."], [0.5, 0.5, 0.5, 1.5, 1.5]);
  assert.equal(A.restartCuts(atoms, words), 0);
  assert.deepEqual(cutIds(atoms), [4]);
});

test("Lite: a restart with no words about it, opening the same way, replaces the old read", () => {
  const first = ["Guys, Claude can control your phone now.", "It types and swipes for you.", "The app is called Mirror and it is free.", "You need a Mac with the latest system."];
  const second = ["Guys, now Claude can control your phone.", "It can type and swipe for you.", "This app is called Mirror, and it is free.", "You will need a Mac on the latest system."];
  const { atoms, words } = say([...first, ...second], [0.5, 0.5, 0.5, 3, 0.5, 0.5, 0.5]);
  A.restartCuts(atoms, words);
  assert.deepEqual(cutIds(atoms), [0, 1, 2, 3]);
});

test("Lite: two different stretches that open alike are both kept", () => {
  const { atoms, words } = say(["Guys, Claude can control your phone now.", "It books flights and pays bills.", "Guys, Claude can control your phone now.", "Next week I test the new camera app and the drone."], [0.5, 3, 0.5]);
  A.markCuts(atoms, words);
  A.restartCuts(atoms, words);
  assert.ok(!atoms[3].auto);
});

test("Lite: a leftover line from an abandoned read, said again soon after, is cut", () => {
  const { atoms, words } = say(["It works through Apple mirroring on your Mac.", "Sorry, one more time.", "Guys, Claude can now control your phone.", "It works through Apple iPhone mirroring on your Mac."], [3, 3, 0.5]);
  A.restartCuts(atoms, words);
  assert.deepEqual(cutIds(atoms), [0, 1]);
});

test("Lite: in a clean take, a line repeated later after a long pause is kept", () => {
  const { atoms, words } = say(["This app edits your talking videos.", "It cuts the pauses and the retakes.", "In short, it edits talking videos for you in one click."], [3, 3]);
  A.restartCuts(atoms, words);
  assert.deepEqual(cutIds(atoms), []);
});
