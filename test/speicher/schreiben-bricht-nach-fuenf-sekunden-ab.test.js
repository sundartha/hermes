import assert from "node:assert/strict";
import { test } from "node:test";

import { makePostgresLeitungsplaetze } from "../../src/store/eingang.js";
import { alsKunde, datenbankMitKunde, gespeicherterAnruf, instanzAuf } from "../helpers/anruf-lesen-speicher.js";

const KUNDE = "t_schreibfrist";
const ANDERER = "t_schreibfrist_anderer";
const FUENF_SEKUNDEN_ALS_KUNDE = [{ anweisung: "5s", sperre: "5s", kunde: KUNDE }];

const beobachtungSql = (ereignis) => `CREATE TABLE schreibprobe (anweisung text, sperre text, kunde text);
  CREATE FUNCTION schreiben_beobachten() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
  INSERT INTO schreibprobe VALUES (current_setting('statement_timeout'), current_setting('lock_timeout'), current_setting('app.current_tenant'));
  RETURN NEW; END $$;
  CREATE TRIGGER schreiben_beobachten BEFORE ${ereignis} FOR EACH ROW EXECUTE FUNCTION schreiben_beobachten()`;

const beobachtet = async (db) => (await db.query("SELECT anweisung, sperre, kunde FROM schreibprobe")).rows;

test("eine Gebuehr wird unter dem Kunden gebucht, den sie betrifft, und das Buchen bricht nach 5 Sekunden ab, statt die Verbindung zu blockieren", async () => {
  const db = await datenbankMitKunde(KUNDE);
  const { store } = await instanzAuf(db);
  await db.exec(beobachtungSql("INSERT ON usage"));
  await alsKunde(db, ANDERER);

  await store.addResearchFeeCostCents(KUNDE, 7);

  assert.deepEqual(await beobachtet(db), FUENF_SEKUNDEN_ALS_KUNDE);
});

test("ein bestelltes Minutenpaket wird unter dem Kunden gespeichert, der es bestellt, und das Speichern bricht nach 5 Sekunden ab, statt die Verbindung zu blockieren", async () => {
  const db = await datenbankMitKunde(KUNDE);
  const { store } = await instanzAuf(db);
  await db.exec(beobachtungSql("INSERT ON minutenpaket"));
  await alsKunde(db, ANDERER);

  await store.minutenpaketAnlegen(KUNDE, {
    rechnung: "in_schreibfrist",
    auftrag: "3d1f0c52-8a4e-4b57-9c43-5a1f6b1d8c22",
    paket: "small",
    minuten: 10,
    preisCents: 599,
    sprache: "de",
    bestelltAt: new Date("2026-01-01T10:00:00.000Z"),
    zustimmungWortlaut: "Zustimmung",
  });

  assert.deepEqual(await beobachtet(db), FUENF_SEKUNDEN_ALS_KUNDE);
});

test("die Zustellung einer Rueckfrage wird unter dem Kunden des Anrufs vermerkt, und das Vermerken bricht nach 5 Sekunden ab, statt die Verbindung zu blockieren", async () => {
  const db = await datenbankMitKunde(KUNDE);
  const { store } = await instanzAuf(db);
  const callId = await gespeicherterAnruf(store, KUNDE);
  await alsKunde(db, KUNDE);
  await db.query("UPDATE call SET consults = $2::jsonb WHERE id = $1", [callId, JSON.stringify([{ id: "c1", status: "open" }])]);
  await db.exec(beobachtungSql("UPDATE ON call"));
  await alsKunde(db, ANDERER);

  await store.zustellungSchreiben(callId, KUNDE, "c1");

  assert.deepEqual(await beobachtet(db), FUENF_SEKUNDEN_ALS_KUNDE);
});

test("eine von Telnyx gemeldete Leitung wird unter dem Kunden des Anrufs eingetragen, und das Eintragen bricht nach 5 Sekunden ab, statt die Verbindung zu blockieren", async () => {
  const db = await datenbankMitKunde(KUNDE);
  const { store } = await instanzAuf(db);
  const callId = await gespeicherterAnruf(store, KUNDE);
  const marker = store.anrufstartMarker;
  const nummern = { von: "+4930111", an: "+4930222" };
  const vermerkt = await marker.vermerkeAuftrag({ callId, tenantId: KUNDE, ...nummern, inhaltVonIso: null, jetztIso: "2026-01-01T10:00:00.000Z" });
  assert.equal(vermerkt, true, "der Anruf ist beauftragt");
  await db.exec(beobachtungSql("UPDATE ON call"));
  await alsKunde(db, ANDERER);

  await marker.ordneLeitungZu({ leitung: "leitung-1", ...nummern });

  assert.deepEqual(await beobachtet(db), FUENF_SEKUNDEN_ALS_KUNDE);
});

test("das Belegen der zwei Plaetze eines ausgehenden Anrufs bricht nach 5 Sekunden ab, statt die Sperre fuer alle Kunden zu halten", async () => {
  const db = await datenbankMitKunde(KUNDE);
  const { store } = await instanzAuf(db);
  const callId = await gespeicherterAnruf(store, KUNDE);
  await db.exec(beobachtungSql("INSERT ON leitungsplatz"));

  const plaetze = makePostgresLeitungsplaetze({ withClient: (arbeit) => arbeit(db) });
  const ergebnis = await plaetze.belegenAusgehend({ callId, tenantId: KUNDE, weg: "elevenlabs", hoechstzahlKunde: 5 });

  assert.deepEqual(ergebnis, { entscheidung: "frei" });
  const fristen = (await beobachtet(db)).map(({ anweisung, sperre }) => ({ anweisung, sperre }));
  assert.deepEqual(fristen, [{ anweisung: "5s", sperre: "5s" }, { anweisung: "5s", sperre: "5s" }]);
});

test("das Anlegen eines ausgehenden Anrufs bricht nach 5 Sekunden ab, statt den Kunden auf eine gehaltene Sperre warten zu lassen", async () => {
  const db = await datenbankMitKunde(KUNDE);
  const { store } = await instanzAuf(db);
  await db.exec(beobachtungSql("INSERT ON call"));

  const ergebnis = await store.beanspruecheAnruf({
    felder: { direction: "outbound", from: "+4930555000901", to: "+4915112340901", goal: "Termin", tenantId: KUNDE, provider: "telnyx" },
    tenantId: KUNDE,
    platz: { tenantId: KUNDE, weg: "telnyx", hoechstzahlKunde: 5 },
    wartet: false,
    pruefe: async () => null,
    messung: { stoppeSperre: () => {}, teil: (_name, lauf) => lauf() },
  });

  assert.equal(ergebnis.call?.to, "+4915112340901", "der Anruf ist angelegt");
  assert.deepEqual(await beobachtet(db), FUENF_SEKUNDEN_ALS_KUNDE);
});
