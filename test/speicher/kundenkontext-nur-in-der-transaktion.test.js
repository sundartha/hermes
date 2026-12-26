import assert from "node:assert/strict";
import { test } from "node:test";

import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { speicherBereiche } from "../../src/store.js";
import { steuereTestUhr } from "../../src/utils/zeitquelle.ts";
import { makePgStore, pgliteAlsRolleOhneSuperuser, schemaMitStartdatenAnlegen } from "../pg-helpers.js";

const KUNDE_A = "t_8322_k2_a";
const KUNDE_B = "t_8322_k2_b";
const ZIEL = "+4915112348322";
const LANGE_HER = "2000-01-01T00:00:00.000Z";
const ZEHN_JAHRE = 3650;

const EINE_MINUTE_MS = 60_000;

function eineMinuteSpaeter() {
  steuereTestUhr({ art: "vorstellen", ms: EINE_MINUTE_MS });
}

async function ohneKontext(db) {
  await db.query("SELECT set_config('app.current_tenant', '', false)");
}

async function sichtbareAnrufeOhneKontext(db) {
  const { rows } = await db.query("SELECT count(*)::int AS zahl FROM call");
  return rows[0].zahl;
}

async function gebuchteSprachminuten(db, tenantId, callId) {
  await db.query("BEGIN");
  await db.query("SELECT set_config('app.current_tenant', $1, true)", [tenantId]);
  const { rows } = await db.query("SELECT count(*)::int AS zahl FROM usage_event WHERE call_id = $1", [callId]);
  await db.query("COMMIT");
  return rows[0].zahl;
}

async function kundeAnlegen(db, id) {
  await db.query("BEGIN");
  await db.query("SELECT set_config('app.current_tenant', $1, true)", [id]);
  await db.query("INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)", [id]);
  await db.query("COMMIT");
}

async function anrufAnlegen(store, tenantId, from) {
  const call = store.createCall({ direction: "outbound", from, to: ZIEL, goal: "Test 8322", tenantId, provider: "telnyx" });
  await store.persistCall(call.id);
  return call;
}

const poolMitEinerVerbindung = (db) => ({
  withClient: (arbeit) => arbeit({ query: (text, werte) => db.query(text, werte), exec: (sql) => db.exec(sql) }),
});

async function welt() {
  steuereTestUhr({ art: "anhalten" });
  const db = await pgliteAlsRolleOhneSuperuser();
  const runner = poolMitEinerVerbindung(db);
  await makePgStore(runner).init();
  await kundeAnlegen(db, KUNDE_A);
  await kundeAnlegen(db, KUNDE_B);
  const store = makePgStore(runner);
  await store.init();
  const anrufA = await anrufAnlegen(store, KUNDE_A, "+493055580001");
  const anrufB = await anrufAnlegen(store, KUNDE_B, "+493055580002");
  for (const call of [anrufA, anrufB]) {
    await store.markAnswered(call.id);
    eineMinuteSpaeter();
    await store.endCallRecord(call.id);
  }
  await ohneKontext(db);
  return { db, runner, store, anrufA, anrufB };
}

async function danach(w, weg) {
  await ohneKontext(w.db);
  const ergebnis = await weg();
  return { ergebnis, sichtbar: await sichtbareAnrufeOhneKontext(w.db) };
}

const KEIN_KONTEXT = "ohne Kontext darf nach dem Weg keine Anrufzeile sichtbar sein";
const gemeinsameWelt = await welt();

test("kundenkontext: die Gegenprobe sieht einen Kontext, der an der Verbindung hängen bleibt", async () => {
  const w = await welt();
  assert.equal(await sichtbareAnrufeOhneKontext(w.db), 0);
  await w.db.query("SELECT set_config('app.current_tenant', $1, false)", [KUNDE_A]);
  assert.equal(await sichtbareAnrufeOhneKontext(w.db), 1);
});

test("kundenkontext: nach dem Zählen ausgehender Anrufe hängt kein Kundenkontext an der Verbindung", async () => {
  const w = await welt();
  const { ergebnis, sichtbar } = await danach(w, () => w.store.countOutboundCallsSince(LANGE_HER, { tenantId: KUNDE_A }));
  assert.equal(ergebnis, 1);
  assert.equal(sichtbar, 0, KEIN_KONTEXT);
});

test("kundenkontext: nach dem Lesen des Gesprächsgedächtnisses hängt kein Kundenkontext an der Verbindung", async () => {
  const w = await welt();
  await w.store.updateSettings(KUNDE_A, { allowCallMemory: true });
  const { ergebnis, sichtbar } = await danach(w, () => w.store.counterpartyMemoryGelesen(KUNDE_A, ZIEL));
  assert.ok(Array.isArray(ergebnis));
  assert.equal(sichtbar, 0, KEIN_KONTEXT);
});

test("kundenkontext: nach einem Anrufende mit Buchung der Minuten hängt kein Kundenkontext an der Verbindung", async () => {
  const w = await welt();
  const call = await anrufAnlegen(w.store, KUNDE_A, "+493055580003");
  await w.store.markAnswered(call.id);
  eineMinuteSpaeter();
  const { ergebnis, sichtbar } = await danach(w, () => w.store.endCallRecord(call.id));
  assert.equal(ergebnis.status, "completed");
  assert.equal(sichtbar, 0, KEIN_KONTEXT);
  assert.equal(await gebuchteSprachminuten(w.db, KUNDE_A, call.id), 1, "das Ende bucht die Sprachminute wie vorher");
});

test("kundenkontext: nach dem Anhängen und Löschen eines Transkripts hängt kein Kundenkontext an der Verbindung", async () => {
  const w = await welt();
  const angehaengt = await danach(w, () => w.store.addTranscript(w.anrufA.id, "agent", "Guten Tag"));
  assert.equal(angehaengt.ergebnis.text, "Guten Tag");
  assert.equal(angehaengt.sichtbar, 0, KEIN_KONTEXT);
  const geloescht = await danach(w, () => w.store.purgeTranscript(w.anrufA.id));
  assert.equal(geloescht.sichtbar, 0, KEIN_KONTEXT);
});

test("kundenkontext: nach dem Zählen und Ändern eines Anrufzählers hängt kein Kundenkontext an der Verbindung", async () => {
  const w = await welt();
  const call = await anrufAnlegen(w.store, KUNDE_A, "+493055580004");
  const { ergebnis, sichtbar } = await danach(w, () => w.store.countNoSpeechTurn(call.id));
  assert.equal(ergebnis, 1);
  assert.equal(sichtbar, 0, KEIN_KONTEXT);
});

test("kundenkontext: nach dem Vermerk der Abrechnung hängt kein Kundenkontext an der Verbindung", async () => {
  const w = await welt();
  const { ergebnis, sichtbar } = await danach(w, () => w.store.markBilled(w.anrufA.id));
  assert.ok(ergebnis.billedAt);
  assert.equal(sichtbar, 0, KEIN_KONTEXT);
});

test("kundenkontext: nach dem Zählen der Anrufe seit einem Zeitpunkt hängt kein Kundenkontext an der Verbindung", async () => {
  const w = await welt();
  const { ergebnis, sichtbar } = await danach(w, () => w.store.zaehleAnrufeSeit(KUNDE_A, LANGE_HER));
  assert.equal(ergebnis, 1);
  assert.equal(sichtbar, 0, KEIN_KONTEXT);
});

test("kundenkontext: nach dem Export der Anrufe eines Kunden hängt kein Kundenkontext an der Verbindung", async () => {
  const w = await welt();
  const alle = await danach(w, () => w.store.exportTenantDataGelesen(KUNDE_A));
  assert.deepEqual(alle.ergebnis.calls.map((call) => call.id), [w.anrufA.id]);
  assert.equal(alle.sichtbar, 0, KEIN_KONTEXT);
  const neueste = await danach(w, () => w.store.exportTenantDataGelesen(KUNDE_A, { anrufe: 5 }));
  assert.deepEqual(neueste.ergebnis.calls.map((call) => call.id), [w.anrufA.id]);
  assert.equal(neueste.sichtbar, 0, KEIN_KONTEXT);
});

test("kundenkontext: nach dem Lesen der Anrufe aller Kunden für den Bericht hängt kein Kundenkontext an der Verbindung", async () => {
  const w = await welt();
  const { ergebnis, sichtbar } = await danach(w, () => w.store.exportTenantDataGelesen(null, { bericht: true }));
  assert.deepEqual(ergebnis.calls.map((call) => call.id), [w.anrufA.id, w.anrufB.id]);
  assert.equal(sichtbar, 0, KEIN_KONTEXT);
});

test("kundenkontext: nach dem Lesen offener Sprachminuten hängt kein Kundenkontext an der Verbindung", async () => {
  const w = await welt();
  const { ergebnis, sichtbar } = await danach(w, () => w.store.offeneSprachminuten(LANGE_HER));
  assert.deepEqual(ergebnis.map((offen) => offen.call.id), [w.anrufA.id, w.anrufB.id]);
  assert.equal(sichtbar, 0, KEIN_KONTEXT);
});

test("kundenkontext: nach der Aufbewahrung hängt kein Kundenkontext an der Verbindung", async () => {
  const w = await welt();
  const { ergebnis, sichtbar } = await danach(w, () => w.store.pruneOldData(ZEHN_JAHRE, ZEHN_JAHRE));
  assert.equal(ergebnis.calls, 0);
  assert.equal(sichtbar, 0, KEIN_KONTEXT);
});

const POSTEINGANG_SEITE = 5;
const PUNKT = "Rueckruf bei Meier";
const eintraege = (seite) => seite.entries.map((eintrag) => [eintrag.call_id, eintrag.action_items]);
const kundenspalte = (spalte) => async (w, { kunde }) =>
  (await alsKunde(w.db, kunde, { text: `SELECT ${spalte} AS wert FROM tenant WHERE id = $1`, werte: [kunde] }))[0].wert;
const imPosteingang = async ({ store }, { anruf }) => {
  await store.markInboxEntry(anruf.id, true);
  await store.addActionItem(anruf.id, PUNKT, "todo");
};

const WEGE_OHNE_REST = [
  {
    name: "Lesen des Kunden",
    vorher: ({ store }, { kunde }) => store.updateSettings(kunde, { agentName: "Iris" }),
    weg: ({ store }, { kunde }) => store.kunde(kunde),
    wirkung: (_w, _daten, gelesen) => gelesen.settings.agentName,
    erwartet: () => "Iris",
  },
  {
    name: "Speichern der eigenen Nummer",
    weg: ({ store }, { kunde }) => store.setPrivateNumber(kunde, ZIEL),
    wirkung: kundenspalte("private_number"),
    erwartet: () => ZIEL,
  },
  {
    name: "Speichern der Zeitzone",
    weg: ({ store }, { kunde }) => store.setTenantGeo(kunde, { timezone: "Europe/Vienna" }),
    wirkung: kundenspalte("timezone"),
    erwartet: () => "Europe/Vienna",
  },
  {
    name: "Speichern des Namens",
    weg: ({ store }, { kunde }) => speicherBereiche(store).mandantProfil.identitaetSetzen(kunde, { firstName: "Grace", lastName: "Hopper" }),
    wirkung: kundenspalte("owner_name"),
    erwartet: () => "Grace Hopper",
  },
  {
    name: "Anlegen einer Aufgabe",
    weg: ({ store }, { anruf }) => store.addActionItem(anruf.id, PUNKT, "todo"),
    wirkung: (w, { kunde }) => alsKunde(w.db, kunde, { text: "SELECT text FROM action_item WHERE tenant_id = $1", werte: [kunde] }),
    erwartet: () => [{ text: PUNKT }],
  },
  {
    name: "Lesen der Aufgaben eines Anrufs",
    vorher: ({ store }, { anruf }) => store.addActionItem(anruf.id, PUNKT, "todo"),
    weg: ({ store }, { anruf }) => store.callActionItems(anruf.id),
    wirkung: (_w, _daten, gelesen) => gelesen.map((punkt) => punkt.text),
    erwartet: () => [PUNKT],
  },
  {
    name: "Abruf des Posteingangs",
    vorher: imPosteingang,
    weg: ({ store }, { kunde }) => store.takeInboxEntries(kunde, { limit: POSTEINGANG_SEITE, includeSeen: false }),
    wirkung: (_w, _daten, seite) => [eintraege(seite), seite.marked],
    erwartet: ({ anruf }) => [[[anruf.id, [PUNKT]]], 1],
  },
  {
    name: "Abruf des Posteingangs mit Rückschau",
    vorher: imPosteingang,
    weg: ({ store }, { kunde }) => store.takeInboxEntries(kunde, { limit: POSTEINGANG_SEITE, includeSeen: true }),
    wirkung: (_w, _daten, seite) => eintraege(seite),
    erwartet: ({ anruf }) => [[anruf.id, [PUNKT]]],
  },
  {
    name: "Anlegen einer Meldung",
    weg: ({ store }, { anruf }) => store.addNotification("Anruf beendet", "Text", { callId: anruf.id, reason: "mailbox" }),
    wirkung: (w, { kunde }) => alsKunde(w.db, kunde, { text: "SELECT title, reason FROM notification WHERE tenant_id = $1", werte: [kunde] }),
    erwartet: () => [{ title: "Anruf beendet", reason: "mailbox" }],
  },
];

for (const [nummer, { name, vorher = async () => {}, weg, wirkung, erwartet }] of WEGE_OHNE_REST.entries()) {
  test(`kundenkontext: ${name} wirkt für den Kunden, danach hängt kein Kundenkontext an der Verbindung`, async () => {
    const kunde = `t_9043_weg_${nummer}`;
    await kundeAnlegen(gemeinsameWelt.db, kunde);
    const daten = { kunde, anruf: await anrufAnlegen(gemeinsameWelt.store, kunde, `+49305558100${nummer}`) };
    await vorher(gemeinsameWelt, daten);
    const { ergebnis, sichtbar } = await danach(gemeinsameWelt, () => weg(gemeinsameWelt, daten));
    assert.equal(sichtbar, 0, KEIN_KONTEXT);
    assert.deepEqual(await wirkung(gemeinsameWelt, daten, ergebnis), erwartet(daten));
  });
}

async function kundeAnDerVerbindung(db) {
  const { rows } = await db.query("SELECT coalesce(current_setting('app.current_tenant', true), '') AS kunde");
  return rows[0].kunde;
}

async function alsKunde(db, tenantId, { text, werte = [] }) {
  await db.query("BEGIN");
  await db.query("SELECT set_config('app.current_tenant', $1, true)", [tenantId]);
  const { rows } = await db.query(text, werte);
  await db.query("COMMIT");
  return rows;
}

const KEIN_KUNDE = "an der zurückgegebenen Verbindung darf kein Kunde mehr hängen";
const KONVERSATION = "conv_8825";
const GEBUNDEN_AM = "2026-01-01T00:00:00.000Z";
const NUMMER_OHNE_LAND = "+4930555008825";
const ABGELEHNT = /Schreiben abgelehnt \(Test\)/;

async function schreibenAblehnen(db, tabelle) {
  await db.exec(`CREATE FUNCTION test_ablehnen() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Schreiben abgelehnt (Test)'; END $$;
    CREATE TRIGGER test_ablehnen BEFORE UPDATE ON ${tabelle} FOR EACH ROW EXECUTE FUNCTION test_ablehnen();`);
}

async function weltMitNummerOhneLand() {
  const w = await welt();
  await alsKunde(w.db, KUNDE_A, {
    text: "INSERT INTO number (id, tenant_id, e164, provider, status, country) VALUES ('num_8825', $1, $2, 'telnyx', 'active', NULL)",
    werte: [KUNDE_A, NUMMER_OHNE_LAND],
  });
  return w;
}

async function weltMitLaufendemAnruf() {
  const w = await welt();
  const call = w.store.createCall({ direction: "outbound", from: "+493055588250", to: ZIEL, goal: "Test 8825", tenantId: KUNDE_A, provider: "telnyx" });
  Object.assign(call, { costProfile: KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI, answeredAt: GEBUNDEN_AM });
  await w.store.persistCall(call.id);
  const andereInstanz = makePgStore(w.runner);
  await andereInstanz.init();
  await ohneKontext(w.db);
  return { ...w, call, andereInstanz };
}

async function gespraechBinden({ store, call }) {
  const stand = await store.leseCall(call.id);
  return store.bindInboundElConversation(call.id, { conversationId: KONVERSATION, nowIso: GEBUNDEN_AM, stand }).dauerhaft;
}

test("kundenkontext: nach dem Start an einer leeren Datenbank und nach einem weiteren Start hängt kein Kunde an der Verbindung", async () => {
  const db = await pgliteAlsRolleOhneSuperuser();
  await makePgStore(poolMitEinerVerbindung(db)).init();
  assert.equal(await kundeAnDerVerbindung(db), "", KEIN_KUNDE);
  await ohneKontext(db);
  await makePgStore(poolMitEinerVerbindung(db)).init();
  assert.equal(await kundeAnDerVerbindung(db), "", KEIN_KUNDE);
});

test("kundenkontext: scheitert der Start beim Anlegen der Startdaten, hängt kein Kunde an der Verbindung", async () => {
  const w = await welt();
  await w.db.exec("ALTER TABLE calendar_event RENAME TO calendar_event_weg");
  await assert.rejects(makePgStore(w.runner).init(), /calendar_event/);
  assert.equal(await kundeAnDerVerbindung(w.db), "", KEIN_KUNDE);
});

test("kundenkontext: nach einer Migration, die das Land einer Kundennummer nachträgt, hängt kein Kunde an der Verbindung", async () => {
  const w = await weltMitNummerOhneLand();
  await schemaMitStartdatenAnlegen(w.db);
  assert.equal(await kundeAnDerVerbindung(w.db), "", KEIN_KUNDE);
  assert.deepEqual(await alsKunde(w.db, KUNDE_A, { text: "SELECT country FROM number WHERE id = 'num_8825'" }), [{ country: "DE" }]);
});

test("kundenkontext: scheitert die Migration an der Nummer eines Kunden, hängt dieser Kunde nicht an der Verbindung", async () => {
  const w = await weltMitNummerOhneLand();
  await schreibenAblehnen(w.db, "number");
  await assert.rejects(schemaMitStartdatenAnlegen(w.db), ABGELEHNT);
  assert.equal(await kundeAnDerVerbindung(w.db), "", KEIN_KUNDE);
});

test("kundenkontext: nach dem Wiederanbinden eines laufenden Anrufs hängt kein Kunde an der Verbindung", async () => {
  const w = await weltMitLaufendemAnruf();
  const angebunden = await w.andereInstanz.attachActiveCall(w.call.id, { mandant: KUNDE_A });
  assert.equal(angebunden?.id, w.call.id);
  assert.equal(await kundeAnDerVerbindung(w.db), "", KEIN_KUNDE);
});

test("kundenkontext: scheitert das Wiederanbinden, hängt kein Kunde an der Verbindung", async () => {
  const w = await weltMitLaufendemAnruf();
  await w.db.exec("ALTER TABLE transcript_segment RENAME TO transcript_segment_weg");
  await assert.rejects(w.andereInstanz.attachActiveCall(w.call.id, { mandant: KUNDE_A }), /transcript_segment/);
  assert.equal(await kundeAnDerVerbindung(w.db), "", KEIN_KUNDE);
});

test("kundenkontext: nach dem Schreiben der Gesprächskennung hängt kein Kunde an der Verbindung", async () => {
  const w = await weltMitLaufendemAnruf();
  assert.equal(await gespraechBinden(w), true);
  assert.equal(await kundeAnDerVerbindung(w.db), "", KEIN_KUNDE);
  const [zeile] = await alsKunde(w.db, KUNDE_A, { text: "SELECT elevenlabs_conversation_id AS kennung FROM call WHERE id = $1", werte: [w.call.id] });
  assert.equal(zeile.kennung, KONVERSATION);
});

test("kundenkontext: scheitert das Schreiben der Gesprächskennung, hängt kein Kunde an der Verbindung", async () => {
  const w = await weltMitLaufendemAnruf();
  await schreibenAblehnen(w.db, "call");
  await assert.rejects(gespraechBinden(w), ABGELEHNT);
  assert.equal(await kundeAnDerVerbindung(w.db), "", KEIN_KUNDE);
});
