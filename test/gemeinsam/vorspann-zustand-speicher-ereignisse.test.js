import assert from "node:assert/strict";
import test from "node:test";

import { oeffneFassadeAufPglite } from "../pg-helpers.js";

const { speicher, db } = await oeffneFassadeAufPglite();
const { vorspannZustand } = speicher;

const TTL_MS = 120_000;
const ANRUF = { tenantId: "t_ereignis", callId: "call_ereignis" };
const ANDERER = { tenantId: "t_ereignis", callId: "call_andere" };

for (const mandant of [ANRUF.tenantId, "t_einzel"]) {
  await db.query(`INSERT INTO tenant (id, status) VALUES ($1, 'active')`, [mandant]);
}

test("Speicher-Zustand: frisch angelegt ist die Zeile ohne Bein, ohne Marken und nicht abgehoben, und eine Kopie ändert sie nicht", async () => {
  await vorspannZustand.anlegen({ ...ANRUF, token: "tok", text: "Satz", ttlMs: TTL_MS });
  const zeile = await vorspannZustand.lade(ANRUF);
  assert.deepEqual(zeile, { calleeId: null, token: "tok", text: "Satz", stand: {}, aufgelegt: [], abgehoben: false, elBeinId: null });
  zeile.stand.ABGEHOBEN = 1;
  assert.deepEqual((await vorspannZustand.lade(ANRUF)).stand, {});
  assert.equal(await vorspannZustand.lade(ANDERER), undefined);
  await vorspannZustand.loesche(ANRUF);
});

test("Speicher-Zustand: die erste Bein-Kennung gewinnt, und ohne Zeile gibt es keine", async () => {
  await vorspannZustand.anlegen({ ...ANRUF, token: "tok", text: "Satz", ttlMs: TTL_MS });
  assert.equal(await vorspannZustand.setzeCallee({ ...ANRUF, calleeId: "cc_eins" }), "cc_eins");
  assert.equal(await vorspannZustand.setzeCallee({ ...ANRUF, calleeId: "cc_zwei" }), "cc_eins");
  assert.equal((await vorspannZustand.lade(ANRUF)).calleeId, "cc_eins");
  assert.equal(await vorspannZustand.setzeCallee({ ...ANDERER, calleeId: "cc_drei" }), undefined);
  await vorspannZustand.loesche(ANRUF);
});

test("Speicher-Zustand: das Abheben lässt sich nur einmal beanspruchen", async () => {
  await vorspannZustand.anlegen({ ...ANRUF, token: "tok", text: "Satz", ttlMs: TTL_MS });
  assert.equal(await vorspannZustand.beanspruecheAbgehoben(ANRUF), true);
  assert.equal(await vorspannZustand.beanspruecheAbgehoben(ANRUF), false);
  assert.equal((await vorspannZustand.lade(ANRUF)).abgehoben, true);
  assert.equal(await vorspannZustand.beanspruecheAbgehoben(ANDERER), false);
  await vorspannZustand.loesche(ANRUF);
});

test("Speicher-Zustand: gespeicherte Marken bleiben, neue kommen dazu, die aufgelegten Beine ersetzt der neue Stand", async () => {
  await vorspannZustand.anlegen({ ...ANRUF, token: "tok", text: "Satz", ttlMs: TTL_MS });
  await vorspannZustand.speichere({ ...ANRUF, stand: { ABGEHOBEN: 1 }, aufgelegt: ["cc_eins", "cc_zwei"] });
  await vorspannZustand.speichere({ ...ANRUF, stand: { ABGEHOBEN: 9, WIEDERGABE: 2 }, aufgelegt: ["cc_zwei"] });
  const zeile = await vorspannZustand.lade(ANRUF);
  assert.deepEqual(zeile.stand, { ABGEHOBEN: 1, WIEDERGABE: 2 });
  assert.deepEqual(zeile.aufgelegt, ["cc_zwei"]);
  await vorspannZustand.speichere({ ...ANDERER, stand: { ABGEHOBEN: 1 }, aufgelegt: [] });
  assert.equal(await vorspannZustand.lade(ANDERER), undefined);
  await vorspannZustand.loesche(ANRUF);
});

test("Abnahme 2 und 3 (Speicher): ein Speichern mit veralteter Kopie nimmt ein eingetragenes Bein nicht zurueck, Einzeländerungen sind einmalig und wirken pro Bein", async () => {
  const ref = { tenantId: "t_einzel", callId: "call_einzel_speicher" };
  await vorspannZustand.anlegen({ ...ref, token: "tok", text: "Satz", ttlMs: TTL_MS });
  const veraltet = await vorspannZustand.lade(ref);
  await vorspannZustand.legeAufgelegtAn({ ...ref, bein: "a" });
  await vorspannZustand.legeAufgelegtAn({ ...ref, bein: "a" });
  await vorspannZustand.legeAufgelegtAn({ ...ref, bein: "b" });
  await vorspannZustand.speichere({ ...ref, stand: { M: 1 } });
  assert.deepEqual(veraltet.aufgelegt, []);
  assert.deepEqual((await vorspannZustand.lade(ref)).aufgelegt, ["a", "b"]);
  assert.deepEqual((await vorspannZustand.lade(ref)).stand, { M: 1 });
  await vorspannZustand.nimmAufgelegtWeg({ ...ref, bein: "a" });
  assert.deepEqual((await vorspannZustand.lade(ref)).aufgelegt, ["b"]);
  await vorspannZustand.speichere({ ...ref, stand: { M: 2 } });
  assert.deepEqual((await vorspannZustand.lade(ref)).aufgelegt, ["b"]);
  await vorspannZustand.nimmAufgelegtWeg({ ...ref, bein: "x" });
  assert.deepEqual((await vorspannZustand.lade(ref)).aufgelegt, ["b"]);
  await vorspannZustand.speichere({ ...ref, stand: {}, aufgelegt: ["c"] });
  assert.deepEqual((await vorspannZustand.lade(ref)).aufgelegt, ["c"]);
  await vorspannZustand.legeAufgelegtAn({ tenantId: "t_einzel", callId: "call_ohne_zeile", bein: "a" });
  assert.equal(await vorspannZustand.lade({ tenantId: "t_einzel", callId: "call_ohne_zeile" }), undefined);
  await vorspannZustand.loesche(ref);
});

test("6759: legeAufgelegtAn meldet im Speicher, ob dieser Aufruf das Bein eingetragen hat", async () => {
  const ref = { tenantId: "t_einzel", callId: "call_einzel_anspruch" };
  await vorspannZustand.anlegen({ ...ref, token: "tok", text: "Satz", ttlMs: TTL_MS });
  assert.equal(await vorspannZustand.legeAufgelegtAn({ ...ref, bein: "a" }), true);
  assert.equal(await vorspannZustand.legeAufgelegtAn({ ...ref, bein: "a" }), false);
  assert.equal(await vorspannZustand.legeAufgelegtAn({ ...ref, bein: "b" }), true);
  assert.equal(await vorspannZustand.legeAufgelegtAn({ tenantId: "t_einzel", callId: "call_einzel_ohne_zeile", bein: "a" }), false);
  await vorspannZustand.loesche(ref);
});
