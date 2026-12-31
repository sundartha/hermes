import test, { before } from "node:test";
import assert from "node:assert/strict";
import { neueTestdatenbank } from "../testdatenbank.js";

let makePgStore, BOOTSTRAP, WEBHOOK_ANCHOR_HISTORY;
before(async () => {
  await import("../../src/config.ts");
  ({ makePgStore } = await import("../../src/store/pg.js"));
  ({ BOOTSTRAP_TENANT_ID: BOOTSTRAP } = await import("../../src/begriffe/mandant.ts"));
  ({ WEBHOOK_ANCHOR_HISTORY } = await import("../../src/begriffe/speicher.ts"));
});

async function makePgTestStore() {
  const db = await neueTestdatenbank();
  const runner = {
    withClient: (fn) => fn({ query: (text, params) => db.query(text, params), exec: (sql) => db.exec(sql) }),
  };
  const store = makePgStore(runner);
  await store.init();
  return { store, runner };
}

const UEBERLAUF = 2;

const newCall = (over = {}) => ({
  direction: "inbound",
  from: "+49",
  to: "+49",
  tenantId: BOOTSTRAP,
  ...over,
});

test("SEC-P1-10: der Ringpuffer deckelt bei WEBHOOK_ANCHOR_HISTORY, aelteste fallen raus", async () => {
  const { store, runner } = await makePgTestStore();
  const created = store.createCall(newCall());
  const total = WEBHOOK_ANCHOR_HISTORY + UEBERLAUF;
  for (let i = 0; i < total; i++) await store.recordWebhookAnchors(created.id, [`t:${i}`]);
  const kept = (await store.leseCall(created.id)).webhookAnchors;
  assert.equal(kept.length, WEBHOOK_ANCHOR_HISTORY, "der Deckel haelt");
  assert.equal(kept[0], `t:${UEBERLAUF}`, "die aeltesten Anker sind herausgefallen");
  assert.equal(kept.at(-1), `t:${total - 1}`, "der juengste Anker steht am Ende");
  const reopened = makePgStore(runner);
  await reopened.init();
  assert.deepEqual(
    (await reopened.leseCall(created.id)).webhookAnchors,
    kept,
    "der gedeckelte Ringpuffer ueberlebt den Reopen",
  );
});

test("SEC-P1-11: bekannte Anker schreiben nicht doppelt, unbekannter Call wirft nicht", async () => {
  const { store } = await makePgTestStore();
  const created = store.createCall(newCall());
  await store.recordWebhookAnchors(created.id, ["e:dup"]);
  await store.recordWebhookAnchors(created.id, ["e:dup"]);
  assert.deepEqual((await store.leseCall(created.id)).webhookAnchors, ["e:dup"]);
  assert.equal(
    await store.recordWebhookAnchors("call_gibt_es_nicht", ["e:x"]),
    null,
    "ein verspaeteter Retry fuer einen unbekannten Call darf den Setter nicht crashen",
  );
});
