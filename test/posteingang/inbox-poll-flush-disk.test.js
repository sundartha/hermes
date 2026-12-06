import test, { before, after, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "fs";
import os from "os";
import path from "path";
import { seedState, seedCall } from "../helpers.js";
import { importNachUmgebung } from "../gemeinsam/umgebung-import.js";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";

const TENANT = BOOTSTRAP_TENANT_ID;

describe("INBOX-P2 Ebene B: json-Backend, save() NUR bei marked > 0", () => {
  let dataDir;
  let jsonStore;

  before(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "hermes-inbox-flush-"));
    const seed = seedState({ calls: [] });
    fs.writeFileSync(path.join(dataDir, "store.json"), JSON.stringify(seed));
    [jsonStore] = await importNachUmgebung({ DATA_DIR: dataDir }, () => import("../../src/store/json.js"));
    jsonStore.load();
  });

  after(() => {
    delete process.env.DATA_DIR;
  });

  function countingSaves(run) {
    const original = fs.renameSync;
    let count = 0;
    fs.renameSync = (...args) => {
      count += 1;
      return original(...args);
    };
    try {
      return { result: run(), count };
    } finally {
      fs.renameSync = original;
    }
  }

  test("B0: Positiv-Kontrolle des Messinstruments - jsonStore.save() zaehlt genau 1", () => {
    const { count } = countingSaves(() => jsonStore.save());
    assert.equal(count, 1);
  });

  test("B1: Leer-Poll (kein qualifizierter Call) -> 0 save(), marked=0", () => {
    const { result, count } = countingSaves(() =>
      jsonStore.takeInboxEntries(TENANT, { limit: 20, includeSeen: false }),
    );
    assert.equal(count, 0);
    assert.equal(result.marked, 0);
    assert.equal(result.entries.length, 0);
  });

  test("B2: ein neuer qualifizierter Call -> genau 1 save(), marked=1", () => {
    const call = seedCall({
      id: "call_flush_1",
      tenantId: TENANT,
      status: "completed",
      startedAt: "2026-08-21T09:00:00.000Z",
      inboxEntryAt: "2026-08-21T09:05:00.000Z",
      inboxSeenAt: null,
    });
    jsonStore.load().calls.push(call);

    const { result, count } = countingSaves(() =>
      jsonStore.takeInboxEntries(TENANT, { limit: 20, includeSeen: false }),
    );
    assert.equal(count, 1);
    assert.equal(result.marked, 1);
    assert.equal(result.entries.length, 1);
    assert.equal(result.entries[0].call_id, "call_flush_1");
  });

  test("B3: zweiter Poll danach -> 0 save(), leer", () => {
    const { result, count } = countingSaves(() =>
      jsonStore.takeInboxEntries(TENANT, { limit: 20, includeSeen: false }),
    );
    assert.equal(count, 0);
    assert.equal(result.entries.length, 0);
  });

  test("B4: includeSeen:true liest erneut, OHNE zu markieren -> 0 save()", () => {
    const { result, count } = countingSaves(() =>
      jsonStore.takeInboxEntries(TENANT, { limit: 20, includeSeen: true }),
    );
    assert.equal(count, 0);
    assert.equal(result.marked, 0);
    assert.equal(result.entries.length, 1);
  });
});

const QUALIFIED_CALL_COUNT = 3;
const NO_LIMIT_CAP = 20;

function threeQualifiedCalls(prefix) {
  return Array.from({ length: QUALIFIED_CALL_COUNT }, (_unused, index) =>
    seedCall({
      id: `${prefix}${index}`,
      direction: "inbound",
      status: "completed",
      startedAt: `2026-08-21T09:0${index}:00.000Z`,
      inboxEntryAt: "2026-08-21T10:00:00.000Z",
      inboxSeenAt: null,
    }),
  );
}

test("INBOX-P2 C3: Struktur-Beleg - takeInboxEntries ist kein Thenable und markiert im selben synchronen Durchlauf", async () => {
  const store = await import("../../src/store.js");
  store.load().calls.push(...threeQualifiedCalls("call_sync_"));
  const result = store.takeInboxEntries(TENANT, {
    limit: NO_LIMIT_CAP,
    includeSeen: false,
  });

  assert.equal(
    typeof result.then,
    "undefined",
    "die Rueckgabe darf kein Thenable sein (kein await dazwischen)",
  );
  assert.equal(result.entries.length, QUALIFIED_CALL_COUNT);
  assert.equal(result.marked, QUALIFIED_CALL_COUNT);

  const { calls } = store.load();
  for (const entry of result.entries) {
    const matchingCall = calls.find((call) => call.id === entry.call_id);
    assert.notEqual(matchingCall.inboxSeenAt, null);
  }
});
