// Ordering, inheritance, persistence and expiry rules of the licence state machine.
// Each case mirrors a failure seen in the 0.1.0 audit; deferred promises control completion order.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import esbuild from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = mkdtempSync(path.join(tmpdir(), "ripple-controller-"));
await esbuild.build({
  entryPoints: [path.join(root, "src/license-controller.ts")],
  bundle: true,
  format: "esm",
  platform: "node",
  outfile: path.join(outDir, "controller.mjs"),
  logLevel: "error",
  alias: { obsidian: path.join(root, "tests/fakes/obsidian-min.mjs") },
});
const { LicenseController } = await import(pathToFileURL(path.join(outDir, "controller.mjs")).href);

function deferred() {
  let resolve;
  const promise = new Promise((r) => (resolve = r));
  return { promise, resolve };
}

const OK = (user = "A", expiresAt = "2999-01-01T00:00:00.000Z") => ({ valid: true, payload: { userName: user, expiresAt } });

/** Fake host: data.json is `stored`, verify answers come from `answers` (code -> online -> result or deferred). */
function host({ stored = "", answers = {}, discover = async () => [], persistOk = true, now } = {}) {
  const h = {
    stored,
    calls: [],
    persists: 0,
    changes: 0,
  };
  h.controller = new LicenseController({
    verify: async (code, online) => {
      h.calls.push({ code, online });
      const answer = answers[code]?.[online ? "online" : "local"] ?? { valid: false, reason: "unknown" };
      return answer.promise ? answer.promise : answer;
    },
    discover,
    getCode: () => h.stored,
    persistCode: async (code) => {
      h.persists++;
      if (persistOk) h.stored = code;
      return persistOk;
    },
    onChange: () => h.changes++,
    now,
  });
  return h;
}

test("an inherited code is checked online before it is saved", async () => {
  const h = host({
    answers: { A: { local: OK(), online: { valid: false, reason: "该授权已被吊销" } } },
    discover: async () => ["A"],
  });
  await h.controller.refreshInBackground();
  assert.ok(h.calls.some((c) => c.code === "A" && c.online), "inheritance must reach the licence service");
  assert.equal(h.controller.licensed, false);
  assert.equal(h.stored, "", "a revoked sibling code must not be inherited");
});

test("an inherited code that passes online is saved and unlocks", async () => {
  const h = host({ answers: { A: { online: OK() } }, discover: async () => ["A"] });
  await h.controller.refreshInBackground();
  assert.equal(h.controller.licensed, true);
  assert.equal(h.stored, "A");
});

test("clearing the licence wins over a startup check that answers later", async () => {
  const pending = deferred();
  const h = host({ stored: "A", answers: { A: { local: OK(), online: pending } } });
  await h.controller.loadLocal();
  const background = h.controller.refreshInBackground();
  await h.controller.clear();
  pending.resolve(OK());
  await background;
  assert.equal(h.controller.licensed, false);
  assert.equal(h.stored, "");
});

test("a manual activation wins over an inheritance scan that finishes later", async () => {
  const scan = deferred();
  const h = host({
    answers: { A: { online: OK("A") }, B: { online: OK("B") } },
    discover: () => scan.promise,
  });
  const background = h.controller.refreshInBackground();
  const outcome = await h.controller.activate("B");
  assert.equal(outcome.applied, true);
  scan.resolve(["A"]);
  await background;
  assert.equal(h.stored, "B");
  assert.equal(h.controller.state.payload.userName, "B");
});

test("nothing is written or changed after unload", async () => {
  const scan = deferred();
  const h = host({ answers: { A: { online: OK() } }, discover: () => scan.promise });
  const background = h.controller.refreshInBackground();
  h.controller.dispose();
  scan.resolve(["A"]);
  await background;
  assert.equal(h.persists, 0);
  assert.equal(h.controller.licensed, false);
});

test("a failed save is reported instead of claiming the code was stored", async () => {
  const h = host({ answers: { B: { online: OK("B") } }, persistOk: false });
  const outcome = await h.controller.activate("B");
  assert.equal(outcome.result.valid, true);
  assert.equal(outcome.saved, false, "the UI must be able to tell the user the code was not saved");
  assert.equal(h.controller.licensed, true, "the verified code still works for this session");
});

test("a licence that expires while running stops unlocking features", async () => {
  let now = Date.parse("2030-01-01T00:00:00.000Z");
  const expiresAt = "2030-01-01T00:00:01.000Z";
  const h = host({ answers: { A: { online: OK("A", expiresAt) } }, now: () => now });
  await h.controller.activate("A");
  assert.equal(h.controller.licensed, true);
  now += 2000;
  assert.equal(h.controller.licensed, false, "expiry is checked on every use, not only at activation");
  const before = h.changes;
  h.controller.checkExpiry();
  assert.equal(h.controller.state.valid, false);
  assert.match(h.controller.state.reason, /到期/);
  assert.ok(h.changes > before, "the UI is told so it can redraw");
});

test("an online denial of the stored code locks features", async () => {
  const h = host({ stored: "A", answers: { A: { local: OK(), online: { valid: false, reason: "设备数已达上限" } } } });
  await h.controller.loadLocal();
  assert.equal(h.controller.licensed, true);
  await h.controller.refreshInBackground();
  assert.equal(h.controller.licensed, false);
  assert.equal(h.controller.state.reason, "设备数已达上限");
});

// 0.1.4 audit: an old or revoked code must not stand in the way of a valid code elsewhere in the vault.

test("a stored code that has expired gives way to a valid sibling code", async () => {
  const h = host({
    stored: "OLD",
    answers: { OLD: { local: OK(), online: { valid: false, reason: "授权已于 2026-01-01 到期" } }, NEW: { online: OK("NEW") } },
    discover: async () => ["NEW"],
  });
  await h.controller.loadLocal();
  await h.controller.refreshInBackground();
  assert.equal(h.controller.licensed, true);
  assert.equal(h.stored, "NEW", "the renewed code replaces the dead one");
  assert.equal(h.controller.state.payload.userName, "NEW");
});

test("a stored code that still works is kept and the vault is not scanned", async () => {
  let scanned = 0;
  const h = host({
    stored: "A",
    answers: { A: { local: OK(), online: OK() } },
    discover: async () => (scanned++, ["B"]),
  });
  await h.controller.refreshInBackground();
  assert.equal(h.stored, "A");
  assert.equal(scanned, 0);
});

test("the stored code is not retried as its own sibling", async () => {
  const h = host({
    stored: "OLD",
    answers: { OLD: { online: { valid: false, reason: "该授权已被吊销" } } },
    discover: async () => ["OLD"],
  });
  await h.controller.refreshInBackground();
  assert.equal(h.calls.filter((c) => c.code === "OLD" && c.online).length, 1);
  assert.equal(h.controller.licensed, false);
  assert.equal(h.controller.state.reason, "该授权已被吊销", "the user still sees why the stored code failed");
});

test("a sibling code rejected online does not hide a later valid one", async () => {
  const h = host({
    answers: { A: { online: { valid: false, reason: "该授权已被吊销" } }, B: { online: OK("B") } },
    discover: async () => ["A", "B"],
  });
  await h.controller.refreshInBackground();
  assert.equal(h.controller.licensed, true);
  assert.equal(h.stored, "B");
});

test("clearing the licence while siblings are being checked one by one stops the scan", async () => {
  const first = deferred();
  const h = host({ answers: { A: { online: first }, B: { online: OK("B") } }, discover: async () => ["A", "B"] });
  const background = h.controller.refreshInBackground();
  await new Promise((r) => setImmediate(r));
  await h.controller.clear();
  first.resolve({ valid: false, reason: "revoked" });
  await background;
  assert.equal(h.controller.licensed, false);
  assert.equal(h.stored, "");
  assert.ok(!h.calls.some((c) => c.code === "B"), "no further candidates after the user acted");
});

// ---- Hardening: the gate cannot be opened from the console ----

test("writing state on the controller does not unlock it", () => {
  const h = host();
  h.controller.state = { valid: true, payload: { expiresAt: "2999-01-01T00:00:00.000Z" } };
  assert.equal(h.controller.licensed, false);
});

test("replacing the controller's deps does not change what it verifies with", async () => {
  const h = host();
  h.controller.deps = { ...h.controller.deps, verify: async () => OK() };
  const outcome = await h.controller.activate("FORGED");
  assert.equal(outcome.result.valid, false);
  assert.equal(h.controller.licensed, false);
});

test("a second controller built for the same owner cannot open that owner's gate", async () => {
  const owner = {};
  const real = new LicenseController({
    verify: async () => ({ valid: false }), discover: async () => [], getCode: () => "",
    persistCode: async () => true, onChange() {},
  }, owner);
  const Fake = real.constructor;
  const fake = new Fake({
    verify: async () => OK(), discover: async () => [], getCode: () => "FORGED",
    persistCode: async () => true, onChange() {},
  }, owner);
  await fake.loadLocal();
  assert.equal(real.licensed, false);
  assert.equal(fake.licensed, false);
});

test("activating a pasted code with extra text saves and verifies the clean code", async () => {
  const clean = `${"a".repeat(20)}.${"b".repeat(20)}`;
  const h = host({ answers: { [clean]: { online: OK("P") } } });
  const outcome = await h.controller.activate(`卡密：${clean.slice(0, 10)}\n ${clean.slice(10)}。`);
  assert.equal(outcome.result.valid, true);
  assert.equal(h.stored, clean);
  assert.ok(h.calls.every((c) => c.code === clean));
});
