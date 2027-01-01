import { test } from "node:test";
import assert from "node:assert/strict";
import { actionItemKey } from "../../src/posteingang/eingang.ts";
import { aufgabenAmAnruf } from "../gemeinsam/aufgaben-am-anruf.js";
import { makePgTestStore, BOOTSTRAP_TENANT_ID } from "../pg-helpers.js";

async function speicherMitAnrufen() {
  const { store } = await makePgTestStore();
  const anruf = async () => {
    const call = store.createCall({ direction: "outbound", from: "+49", to: "+4915112345678", tenantId: BOOTSTRAP_TENANT_ID });
    await store.persistCall(call.id);
    return call.id;
  };
  return { store, c1: await anruf(), c2: await anruf() };
}

const texte = async (store, callId) => (await aufgabenAmAnruf(store, callId)).map((punkt) => punkt.text);

test("GQ-P4/B1 zweimal dieselbe Nachricht -> ein Item, duplicate:true", async () => {
  const { store, c1 } = await speicherMitAnrufen();
  const first = await store.addActionItem(c1, "Rueckruf bei Herrn Meier");
  const second = await store.addActionItem(c1, "Rueckruf bei Herrn Meier");

  assert.deepEqual(await texte(store, c1), ["Rueckruf bei Herrn Meier"]);
  assert.equal(first.duplicate, false);
  assert.equal(second.duplicate, true);
  assert.equal(second.item.id, first.item.id);
  assert.deepEqual((await store.leseCall(c1)).actionItemIds, [first.item.id]);
});

test("GQ-P4/B1 zwei verschiedene Nachrichten im selben Anruf ergeben zwei Eintraege, auch wenn die eine mit der anderen beginnt", async () => {
  const { store, c1 } = await speicherMitAnrufen();
  await store.addActionItem(c1, "Rueckruf");
  await store.addActionItem(c1, "Rueckruf bei Herrn Meier");

  assert.deepEqual((await texte(store, c1)).sort(), ["Rueckruf", "Rueckruf bei Herrn Meier"]);
});

test("GQ-P4/B1 Dedup gilt pro Call", async () => {
  const { store, c1, c2 } = await speicherMitAnrufen();
  await store.addActionItem(c1, "Rueckruf bei Herrn Meier");
  const zweiter = await store.addActionItem(c2, "Rueckruf bei Herrn Meier");

  assert.equal(zweiter.duplicate, false);
  assert.deepEqual(await texte(store, c1), ["Rueckruf bei Herrn Meier"]);
  assert.deepEqual(await texte(store, c2), ["Rueckruf bei Herrn Meier"]);
});

test("GQ-P4/B1 Grenzfaelle: null, undefined und '' haben denselben Schluessel", () => {
  const faelle = [
    [null, ""],
    [undefined, ""],
    ["", ""],
    ["  Rueckruf   bei Herrn Meier.  ", "rueckruf bei herrn meier"],
    ["Rueckruf bei Herrn Meier?!", "rueckruf bei herrn meier"],
  ];
  for (const [eingabe, schluessel] of faelle) assert.equal(actionItemKey(eingabe), schluessel, String(eingabe));
});
