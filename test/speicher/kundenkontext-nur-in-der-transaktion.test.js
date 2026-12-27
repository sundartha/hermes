import assert from "node:assert/strict";
import { test } from "node:test";

import { KOSTENPROFIL } from "../../src/begriffe/kostenarten.ts";
import { speicherBereiche } from "../../src/store/eingang.js";
import { jetztMs, steuereTestUhr } from "../../src/utils/zeitquelle.ts";
import { makePgStore, pgliteAlsRolleOhneSuperuser, schemaMitStartdatenAnlegen } from "../pg-helpers.js";

const ABSENDER = "+493055580001";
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

async function anrufAnlegen(store, tenantId) {
  const call = store.createCall({ direction: "outbound", from: ABSENDER, to: ZIEL, goal: "Test 8322", tenantId, provider: "telnyx" });
  await store.persistCall(call.id);
  return call;
}

const poolMitEinerVerbindung = (db) => ({
  withClient: (arbeit) => arbeit({ query: (text, werte) => db.query(text, werte), exec: (sql) => db.exec(sql) }),
});

async function welt() {
  const db = await pgliteAlsRolleOhneSuperuser();
  const runner = poolMitEinerVerbindung(db);
  const store = makePgStore(runner);
  await store.init();
  return { db, runner, store };
}

let laufendeNummer = 0;

async function neuerKunde({ db, store }) {
  laufendeNummer += 1;
  const kunde = `t_kontext_${laufendeNummer}`;
  await kundeAnlegen(db, kunde);
  const anruf = await anrufAnlegen(store, kunde);
  await store.markAnswered(anruf.id);
  eineMinuteSpaeter();
  await store.endCallRecord(anruf.id);
  await ohneKontext(db);
  return { kunde, anruf };
}

const KEIN_KONTEXT = "ohne Kontext darf nach dem Weg keine Anrufzeile sichtbar sein";
steuereTestUhr({ art: "anhalten" });
const w = await welt();

async function danach(weg) {
  await ohneKontext(w.db);
  const ergebnis = await weg();
  return { ergebnis, sichtbar: await sichtbareAnrufeOhneKontext(w.db) };
}

async function anrufeZweierKunden() {
  const kunden = [await neuerKunde(w), await neuerKunde(w)];
  const ids = kunden.map(({ anruf }) => anruf.id);
  return { ids, davon: (anrufe) => ids.filter((id) => anrufe.some((anruf) => anruf.id === id)) };
}

test("kundenkontext: die Gegenprobe sieht einen Kontext, der an der Verbindung hängen bleibt", async () => {
  const { kunde } = await neuerKunde(w);
  assert.equal(await sichtbareAnrufeOhneKontext(w.db), 0);
  await w.db.query("SELECT set_config('app.current_tenant', $1, false)", [kunde]);
  assert.equal(await sichtbareAnrufeOhneKontext(w.db), 1);
});

test("kundenkontext: nach dem Zählen ausgehender Anrufe hängt kein Kundenkontext an der Verbindung", async () => {
  const { kunde } = await neuerKunde(w);
  const { ergebnis, sichtbar } = await danach(() => w.store.countOutboundCallsSince(LANGE_HER, { tenantId: kunde }));
  assert.equal(ergebnis, 1);
  assert.equal(sichtbar, 0, KEIN_KONTEXT);
});

test("kundenkontext: nach dem Lesen des Gesprächsgedächtnisses hängt kein Kundenkontext an der Verbindung", async () => {
  const { kunde } = await neuerKunde(w);
  await w.store.updateSettings(kunde, { allowCallMemory: true });
  const { ergebnis, sichtbar } = await danach(() => w.store.counterpartyMemoryGelesen(kunde, ZIEL));
  assert.ok(Array.isArray(ergebnis));
  assert.equal(sichtbar, 0, KEIN_KONTEXT);
});

test("kundenkontext: nach einem Anrufende mit Buchung der Minuten hängt kein Kundenkontext an der Verbindung", async () => {
  const { kunde } = await neuerKunde(w);
  const call = await anrufAnlegen(w.store, kunde);
  await w.store.markAnswered(call.id);
  eineMinuteSpaeter();
  const { ergebnis, sichtbar } = await danach(() => w.store.endCallRecord(call.id));
  assert.equal(ergebnis.status, "completed");
  assert.equal(sichtbar, 0, KEIN_KONTEXT);
  assert.equal(await gebuchteSprachminuten(w.db, kunde, call.id), 1, "das Ende bucht die Sprachminute wie vorher");
});

test("kundenkontext: nach dem Anhängen und Löschen eines Transkripts hängt kein Kundenkontext an der Verbindung", async () => {
  const { anruf } = await neuerKunde(w);
  const angehaengt = await danach(() => w.store.addTranscript(anruf.id, "agent", "Guten Tag"));
  assert.equal(angehaengt.ergebnis.text, "Guten Tag");
  assert.equal(angehaengt.sichtbar, 0, KEIN_KONTEXT);
  const geloescht = await danach(() => w.store.purgeTranscript(anruf.id));
  assert.equal(geloescht.sichtbar, 0, KEIN_KONTEXT);
});

test("kundenkontext: nach dem Zählen und Ändern eines Anrufzählers hängt kein Kundenkontext an der Verbindung", async () => {
  const { kunde } = await neuerKunde(w);
  const call = await anrufAnlegen(w.store, kunde);
  const { ergebnis, sichtbar } = await danach(() => w.store.countNoSpeechTurn(call.id));
  assert.equal(ergebnis, 1);
  assert.equal(sichtbar, 0, KEIN_KONTEXT);
});

test("kundenkontext: nach dem Vermerk der Abrechnung hängt kein Kundenkontext an der Verbindung", async () => {
  const { anruf } = await neuerKunde(w);
  const { ergebnis, sichtbar } = await danach(() => w.store.markBilled(anruf.id));
  assert.ok(ergebnis.billedAt);
  assert.equal(sichtbar, 0, KEIN_KONTEXT);
});

test("kundenkontext: nach dem Zählen der Anrufe seit einem Zeitpunkt hängt kein Kundenkontext an der Verbindung", async () => {
  const { kunde } = await neuerKunde(w);
  const { ergebnis, sichtbar } = await danach(() => w.store.zaehleAnrufeSeit(kunde, LANGE_HER));
  assert.equal(ergebnis, 1);
  assert.equal(sichtbar, 0, KEIN_KONTEXT);
});

test("kundenkontext: nach dem Export der Anrufe eines Kunden hängt kein Kundenkontext an der Verbindung", async () => {
  const { kunde, anruf } = await neuerKunde(w);
  const alle = await danach(() => w.store.exportTenantDataGelesen(kunde));
  assert.deepEqual(alle.ergebnis.calls.map((call) => call.id), [anruf.id]);
  assert.equal(alle.sichtbar, 0, KEIN_KONTEXT);
  const neueste = await danach(() => w.store.exportTenantDataGelesen(kunde, { anrufe: 5 }));
  assert.deepEqual(neueste.ergebnis.calls.map((call) => call.id), [anruf.id]);
  assert.equal(neueste.sichtbar, 0, KEIN_KONTEXT);
});

test("kundenkontext: nach dem Lesen der Anrufe aller Kunden für den Ausfall-Wächter hängt kein Kundenkontext an der Verbindung", async () => {
  const kunden = [(await neuerKunde(w)).kunde, (await neuerKunde(w)).kunde];
  const fenster = { nowMs: jetztMs(), windowMs: 2 * EINE_MINUTE_MS };
  const { ergebnis, sichtbar } = await danach(() => speicherBereiche(w.store).ausfall.anrufeImFenster(fenster));
  const gelesen = ergebnis.map((anruf) => anruf.tenantId);
  assert.deepEqual(kunden.filter((kunde) => gelesen.includes(kunde)), kunden);
  assert.equal(sichtbar, 0, KEIN_KONTEXT);
});

test("kundenkontext: nach dem Lesen offener Sprachminuten hängt kein Kundenkontext an der Verbindung", async () => {
  const { ids, davon } = await anrufeZweierKunden();
  const { ergebnis, sichtbar } = await danach(() => w.store.offeneSprachminuten(LANGE_HER));
  assert.deepEqual(davon(ergebnis.map((offen) => offen.call)), ids);
  assert.equal(sichtbar, 0, KEIN_KONTEXT);
});

test("kundenkontext: nach der Aufbewahrung hängt kein Kundenkontext an der Verbindung", async () => {
  await neuerKunde(w);
  const { ergebnis, sichtbar } = await danach(() => w.store.pruneOldData(ZEHN_JAHRE, ZEHN_JAHRE));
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

for (const { name, vorher = async () => {}, weg, wirkung, erwartet } of WEGE_OHNE_REST) {
  test(`kundenkontext: ${name} wirkt für den Kunden, danach hängt kein Kundenkontext an der Verbindung`, async () => {
    const daten = await neuerKunde(w);
    await vorher(w, daten);
    const { ergebnis, sichtbar } = await danach(() => weg(w, daten));
    assert.equal(sichtbar, 0, KEIN_KONTEXT);
    assert.deepEqual(await wirkung(w, daten, ergebnis), erwartet(daten));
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
  const eigene = await welt();
  const { kunde } = await neuerKunde(eigene);
  await alsKunde(eigene.db, kunde, {
    text: "INSERT INTO number (id, tenant_id, e164, provider, status, country) VALUES ('num_8825', $1, $2, 'telnyx', 'active', NULL)",
    werte: [kunde, NUMMER_OHNE_LAND],
  });
  return { ...eigene, kunde };
}

async function mitLaufendemAnruf({ db, runner, store }) {
  const { kunde } = await neuerKunde({ db, store });
  const call = store.createCall({ direction: "outbound", from: ABSENDER, to: ZIEL, goal: "Test 8825", tenantId: kunde, provider: "telnyx" });
  Object.assign(call, { costProfile: KOSTENPROFIL.TELNYX_OUTBOUND_EL_CONVAI, answeredAt: GEBUNDEN_AM });
  await store.persistCall(call.id);
  const andereInstanz = makePgStore(runner);
  await andereInstanz.init();
  await ohneKontext(db);
  return { db, store, kunde, call, andereInstanz };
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
  const lage = await welt();
  await neuerKunde(lage);
  await lage.db.exec("ALTER TABLE calendar_event RENAME TO calendar_event_weg");
  await assert.rejects(makePgStore(lage.runner).init(), /calendar_event/);
  assert.equal(await kundeAnDerVerbindung(lage.db), "", KEIN_KUNDE);
});

test("kundenkontext: nach einer Migration, die das Land einer Kundennummer nachträgt, hängt kein Kunde an der Verbindung", async () => {
  const lage = await weltMitNummerOhneLand();
  await schemaMitStartdatenAnlegen(lage.db);
  assert.equal(await kundeAnDerVerbindung(lage.db), "", KEIN_KUNDE);
  assert.deepEqual(await alsKunde(lage.db, lage.kunde, { text: "SELECT country FROM number WHERE id = 'num_8825'" }), [{ country: "DE" }]);
});

test("kundenkontext: scheitert die Migration an der Nummer eines Kunden, hängt dieser Kunde nicht an der Verbindung", async () => {
  const lage = await weltMitNummerOhneLand();
  await schreibenAblehnen(lage.db, "number");
  await assert.rejects(schemaMitStartdatenAnlegen(lage.db), ABGELEHNT);
  assert.equal(await kundeAnDerVerbindung(lage.db), "", KEIN_KUNDE);
});

test("kundenkontext: nach dem Wiederanbinden eines laufenden Anrufs hängt kein Kunde an der Verbindung", async () => {
  const lage = await mitLaufendemAnruf(w);
  const angebunden = await lage.andereInstanz.attachActiveCall(lage.call.id, { mandant: lage.kunde });
  assert.equal(angebunden?.id, lage.call.id);
  assert.equal(await kundeAnDerVerbindung(lage.db), "", KEIN_KUNDE);
});

test("kundenkontext: scheitert das Wiederanbinden, hängt kein Kunde an der Verbindung", async () => {
  const lage = await mitLaufendemAnruf(await welt());
  await lage.db.exec("ALTER TABLE transcript_segment RENAME TO transcript_segment_weg");
  await assert.rejects(lage.andereInstanz.attachActiveCall(lage.call.id, { mandant: lage.kunde }), /transcript_segment/);
  assert.equal(await kundeAnDerVerbindung(lage.db), "", KEIN_KUNDE);
});

test("kundenkontext: nach dem Schreiben der Gesprächskennung hängt kein Kunde an der Verbindung", async () => {
  const lage = await mitLaufendemAnruf(w);
  assert.equal(await gespraechBinden(lage), true);
  assert.equal(await kundeAnDerVerbindung(lage.db), "", KEIN_KUNDE);
  const [zeile] = await alsKunde(lage.db, lage.kunde, { text: "SELECT elevenlabs_conversation_id AS kennung FROM call WHERE id = $1", werte: [lage.call.id] });
  assert.equal(zeile.kennung, KONVERSATION);
});

test("kundenkontext: scheitert das Schreiben der Gesprächskennung, hängt kein Kunde an der Verbindung", async () => {
  const lage = await mitLaufendemAnruf(await welt());
  await schreibenAblehnen(lage.db, "call");
  await assert.rejects(gespraechBinden(lage), ABGELEHNT);
  assert.equal(await kundeAnDerVerbindung(lage.db), "", KEIN_KUNDE);
});
