import assert from "node:assert/strict";
import { test } from "node:test";
import pg from "pg";

import { bisWartende } from "../anrufe/vorspann-zwei-instanzen-hilfen.js";
import { warteBis } from "../pg-helpers.js";
import { POSTGRES_VARIABLE, echteDatenbank, mitVerbindung } from "./echtes-postgres.js";
import { SPERR_QUELLE_NAME, sperrAenderungen } from "./sperr-aenderungen.js";

const ZEITGRENZE_MS = 120_000;
const SPERRE = 7619;
const LESUNGEN = 100;
const LESUNGEN_WAEHREND_ZEILENSPERRE = 300;
const WECHSEL_DER_WARTENDEN = 30;
const SPERRE_NEHMEN_SQL = "SELECT pg_advisory_lock($1)";
const SPERRE_GEBEN_SQL = "SELECT pg_advisory_unlock($1)";
const WARTENDE_SQL = "SELECT count(*)::int AS anzahl FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'";
const SITZUNGEN_SQL = "SELECT count(*)::int AS anzahl FROM pg_stat_activity WHERE datname = current_database() AND backend_type = 'client backend'";
const QUELLEN_SITZUNGEN_SQL = "SELECT count(*)::int AS anzahl FROM pg_stat_activity WHERE datname = current_database() AND application_name = $1";
const OBJEKTE_SQL = "SELECT (SELECT count(*) FROM pg_class)::int + (SELECT count(*) FROM pg_proc)::int + (SELECT count(*) FROM pg_namespace)::int AS anzahl";
const SITZUNG_DA_SQL = "SELECT count(*)::int AS anzahl FROM pg_stat_activity WHERE pid = $1";

async function verbunden(adresse) {
  const verbindung = new pg.Client({ connectionString: adresse });
  verbindung.on("error", () => {});
  await verbindung.connect();
  return verbindung;
}

async function anzahl(verbindung, sql, werte = []) {
  const { rows } = await verbindung.query(sql, werte);
  return rows[0].anzahl;
}

function mitschreiben(quelle) {
  const meldungen = [];
  quelle.on("aenderung", (_art, abbild) => meldungen.push(abbild));
  return meldungen;
}

const wartetIn = (abbild, pid) => abbild.sitzungen.some((sitzung) => sitzung.pid === pid && sitzung.wartet);
const nenntIn = (abbild, pid) => abbild.sitzungen.some((sitzung) => sitzung.pid === pid) || abbild.sperren.some((sperre) => sperre.pid === pid);
const sitzungIn = (abbild, pid) => abbild.sitzungen.find((sitzung) => sitzung.pid === pid);

async function mitSperrDatenbank(t) {
  const db = await echteDatenbank(t);
  if (!db) return null;
  const halter = await db.verbinden();
  const wartender = await db.verbinden();
  const leser = await db.verbinden();
  return { db, halter, wartender, leser };
}

test("Tritt eine Sitzung in die Warteschlange einer Sperre ein, meldet die Quelle eine Aenderung mit dieser wartenden Sitzung", { timeout: ZEITGRENZE_MS }, async (t) => {
  const umgebung = await mitSperrDatenbank(t);
  if (!umgebung) return;
  const { db, halter, wartender } = umgebung;
  await halter.query(SPERRE_NEHMEN_SQL, [SPERRE]);
  const quelle = await sperrAenderungen(t, db.adresse);
  const meldungen = mitschreiben(quelle);
  const wartet = wartender.query(SPERRE_NEHMEN_SQL, [SPERRE]);
  await warteBis(t, { quellen: [quelle] }, () => meldungen.some((abbild) => wartetIn(abbild, wartender.processID)));
  assert.ok(wartetIn(meldungen.at(-1), wartender.processID), "die Meldung nennt die wartende Sitzung");
  await halter.query(SPERRE_GEBEN_SQL, [SPERRE]);
  await wartet;
});

test("Verlaesst eine Sitzung die Warteschlange, ohne eine Zeile zu schreiben, endet warteBis auf niemand wartet", { timeout: ZEITGRENZE_MS }, async (t) => {
  const umgebung = await mitSperrDatenbank(t);
  if (!umgebung) return;
  const { db, halter, wartender, leser } = umgebung;
  await halter.query(SPERRE_NEHMEN_SQL, [SPERRE]);
  const quelle = await sperrAenderungen(t, db.adresse);
  const meldungen = mitschreiben(quelle);
  const wartet = wartender.query(SPERRE_NEHMEN_SQL, [SPERRE]);
  await warteBis(t, { quellen: [quelle] }, () => meldungen.some((abbild) => wartetIn(abbild, wartender.processID)));
  await halter.query(SPERRE_GEBEN_SQL, [SPERRE]);
  await warteBis(t, { quellen: [quelle] }, () => !nenntIn(meldungen.at(-1), wartender.processID));
  await wartet;
  assert.equal(await anzahl(leser, WARTENDE_SQL), 0, "nach dem Verlassen wartet niemand mehr");
});

test("Oeffnet eine Sitzung eine Transaktion, schreibt darin und verschwindet, meldet die Quelle jeden dieser Schritte", { timeout: ZEITGRENZE_MS }, async (t) => {
  const umgebung = await mitSperrDatenbank(t);
  if (!umgebung) return;
  const { db, halter } = umgebung;
  await halter.query("CREATE TABLE eintrag (id int PRIMARY KEY)");
  const schreiber = await verbunden(db.adresse);
  const quelle = await sperrAenderungen(t, db.adresse);
  const meldungen = mitschreiben(quelle);
  const pid = schreiber.processID;
  await schreiber.query("BEGIN");
  await warteBis(t, { quellen: [quelle] }, () => sitzungIn(meldungen.at(-1) ?? { sitzungen: [] }, pid)?.offen);
  await schreiber.query("INSERT INTO eintrag (id) VALUES (1)");
  await warteBis(t, { quellen: [quelle] }, () => sitzungIn(meldungen.at(-1), pid)?.schreibt);
  await schreiber.end();
  await warteBis(t, { quellen: [quelle] }, () => sitzungIn(meldungen.at(-1), pid) === undefined);
  assert.equal(sitzungIn(meldungen.at(-1), pid), undefined, "die verschwundene Sitzung steht nicht mehr in der Meldung");
});

test("Liest der Test seine Bedingung hundertmal ueber eine feste und ueber je neue Verbindungen, meldet die Quelle nichts, und die erste Meldung danach enthaelt schon den Wartenden", { timeout: ZEITGRENZE_MS }, async (t) => {
  const umgebung = await mitSperrDatenbank(t);
  if (!umgebung) return;
  const { db, halter, wartender, leser } = umgebung;
  await halter.query(SPERRE_NEHMEN_SQL, [SPERRE]);
  const quelle = await sperrAenderungen(t, db.adresse);
  const meldungen = mitschreiben(quelle);
  for (let lesung = 0; lesung < LESUNGEN; lesung += 1) {
    await anzahl(leser, WARTENDE_SQL);
    const neu = await verbunden(db.adresse);
    await anzahl(neu, WARTENDE_SQL);
    await neu.end();
  }
  const wartet = wartender.query(SPERRE_NEHMEN_SQL, [SPERRE]);
  await warteBis(t, { quellen: [quelle] }, () => meldungen.some((abbild) => wartetIn(abbild, wartender.processID)));
  assert.ok(meldungen.every((abbild) => nenntIn(abbild, wartender.processID)), "die Lesungen des Tests loesen keine Meldung aus");
  assert.ok(nenntIn(meldungen[0], wartender.processID), "die erste Meldung enthaelt schon den absichtlich erzeugten Wartenden");
  await halter.query(SPERRE_GEBEN_SQL, [SPERRE]);
  await wartet;
});

test("Wartet bisWartende 300-mal, waehrend eine Verbindung in offener Transaktion eine Zeile gesperrt haelt, meldet die Quelle nichts, und die erste Meldung danach enthaelt schon den Wartenden", { timeout: ZEITGRENZE_MS }, async (t) => {
  const umgebung = await mitSperrDatenbank(t);
  if (!umgebung) return;
  const { db, halter, wartender } = umgebung;
  await halter.query("CREATE TABLE eintrag (id int PRIMARY KEY)");
  await halter.query("INSERT INTO eintrag (id) VALUES (1)");
  await halter.query("BEGIN");
  await halter.query("SELECT id FROM eintrag WHERE id = 1 FOR UPDATE");
  const quelle = await sperrAenderungen(t, db.adresse);
  const meldungen = mitschreiben(quelle);
  for (let lesung = 0; lesung < LESUNGEN_WAEHREND_ZEILENSPERRE; lesung += 1) {
    await bisWartende(t, { sperren: quelle }, 0);
  }
  const wartet = wartender.query("SELECT id FROM eintrag WHERE id = 1 FOR UPDATE");
  await warteBis(t, { quellen: [quelle] }, () => meldungen.length > 0);
  await bisWartende(t, { sperren: quelle }, 1);
  assert.ok(nenntIn(meldungen[0], wartender.processID), "die Lesungen von bisWartende loesen keine Meldung aus, die erste Meldung enthaelt schon den Wartenden");
  await halter.query("COMMIT");
  await wartet;
});

async function eintrittNachEigenerLesung(t, { quelle, meldungen }, { halter, wartender }) {
  await halter.query(SPERRE_NEHMEN_SQL, [SPERRE]);
  const bisher = meldungen.length;
  const wartet = wartender.query(SPERRE_NEHMEN_SQL, [SPERRE]);
  let gelesen = await quelle.lesen();
  while (!wartetIn(gelesen, wartender.processID)) gelesen = await quelle.lesen();
  const eintrittGemeldet = () => meldungen.slice(bisher).some((abbild) => wartetIn(abbild, wartender.processID));
  await warteBis(t, { quellen: [quelle] }, eintrittGemeldet);
  assert.ok(eintrittGemeldet(), "der Hoerer bekommt den Eintritt gemeldet, den lesen schon gesehen hat");
  await halter.query(SPERRE_GEBEN_SQL, [SPERRE]);
  await wartet;
  await warteBis(t, { quellen: [quelle] }, () => !nenntIn(meldungen.at(-1), wartender.processID));
  await wartender.query(SPERRE_GEBEN_SQL, [SPERRE]);
}

test("Hat lesen den Eintritt in die Warteschlange schon gesehen, bekommt ihn ein weiterer Hoerer derselben Quelle trotzdem gemeldet", { timeout: ZEITGRENZE_MS }, async (t) => {
  const umgebung = await mitSperrDatenbank(t);
  if (!umgebung) return;
  const { db, halter, wartender } = umgebung;
  const quelle = await sperrAenderungen(t, db.adresse);
  const meldungen = mitschreiben(quelle);
  for (let wechsel = 0; wechsel < WECHSEL_DER_WARTENDEN; wechsel += 1) {
    await eintrittNachEigenerLesung(t, { quelle, meldungen }, { halter, wartender });
  }
});

async function nachDemVerlassen(t, { quelle, leser }, { halter, wartender }) {
  const wartet = wartender.query(SPERRE_NEHMEN_SQL, [SPERRE]);
  await bisWartende(t, { sperren: quelle }, 1);
  await halter.query(SPERRE_GEBEN_SQL, [SPERRE]);
  await wartet;
  let wiederWartend = false;
  const geendet = bisWartende(t, { sperren: quelle }, 1).then(() => wiederWartend);
  assert.equal(await anzahl(leser, WARTENDE_SQL), 0, "nach dem Verlassen wartet niemand");
  wiederWartend = true;
  const neuWartet = halter.query(SPERRE_NEHMEN_SQL, [SPERRE]);
  assert.equal(await geendet, true, "bisWartende endet nach dem Verlassen nicht aus dem alten Stand, sondern erst, wenn wieder jemand wartet");
  await wartender.query(SPERRE_GEBEN_SQL, [SPERRE]);
  await neuWartet;
}

test("Hat ein Wartender die Sperre gerade verlassen, endet bisWartende auf einen Wartenden erst, wenn wieder jemand wartet", { timeout: ZEITGRENZE_MS }, async (t) => {
  const umgebung = await mitSperrDatenbank(t);
  if (!umgebung) return;
  const { db, halter, wartender, leser } = umgebung;
  const quelle = await sperrAenderungen(t, db.adresse);
  await halter.query(SPERRE_NEHMEN_SQL, [SPERRE]);
  for (let wechsel = 0; wechsel < WECHSEL_DER_WARTENDEN; wechsel += 1) {
    await nachDemVerlassen(t, { quelle, leser }, { halter, wartender });
  }
});

test("Eine wartende Sitzung in einer anderen Datenbank loest bei der Quelle nichts aus", { timeout: ZEITGRENZE_MS }, async (t) => {
  const umgebung = await mitSperrDatenbank(t);
  if (!umgebung) return;
  const fremd = await mitSperrDatenbank(t);
  const { db, halter, wartender } = umgebung;
  const quelle = await sperrAenderungen(t, db.adresse);
  const meldungen = mitschreiben(quelle);
  const fremdeQuelle = await sperrAenderungen(t, fremd.db.adresse);
  const fremdeMeldungen = mitschreiben(fremdeQuelle);
  await fremd.halter.query(SPERRE_NEHMEN_SQL, [SPERRE]);
  const fremdWartet = fremd.wartender.query(SPERRE_NEHMEN_SQL, [SPERRE]);
  await warteBis(t, { quellen: [fremdeQuelle] }, () => fremdeMeldungen.some((abbild) => wartetIn(abbild, fremd.wartender.processID)));
  await halter.query(SPERRE_NEHMEN_SQL, [SPERRE]);
  const wartet = wartender.query(SPERRE_NEHMEN_SQL, [SPERRE]);
  await warteBis(t, { quellen: [quelle] }, () => meldungen.some((abbild) => wartetIn(abbild, wartender.processID)));
  assert.ok(meldungen.every((abbild) => nenntIn(abbild, wartender.processID)), "die Wartende der anderen Datenbank loest keine Meldung aus");
  assert.deepEqual(meldungen.at(-1).sitzungen.map((sitzung) => sitzung.pid), [wartender.processID], "die Meldung nennt nur die Wartende der eigenen Datenbank");
  await Promise.all([halter.query(SPERRE_GEBEN_SQL, [SPERRE]), fremd.halter.query(SPERRE_GEBEN_SQL, [SPERRE])]);
  await Promise.all([wartet, fremdWartet]);
});

test("Die Quelle erscheint in der beobachteten Datenbank weder als Sitzung noch als Objekt", { timeout: ZEITGRENZE_MS }, async (t) => {
  const umgebung = await mitSperrDatenbank(t);
  if (!umgebung) return;
  const { db, leser } = umgebung;
  const sitzungenVorher = await anzahl(leser, SITZUNGEN_SQL);
  const objekteVorher = await anzahl(leser, OBJEKTE_SQL);
  const quelle = await sperrAenderungen(t, db.adresse);
  assert.equal(await anzahl(leser, SITZUNG_DA_SQL, [quelle.pid]), 1, "die Quelle hat eine eigene Sitzung");
  assert.equal(await anzahl(leser, QUELLEN_SITZUNGEN_SQL, [SPERR_QUELLE_NAME]), 0, "keine Sitzung der Quelle in der beobachteten Datenbank");
  assert.equal(await anzahl(leser, SITZUNGEN_SQL), sitzungenVorher, "die Zahl der Sitzungen der beobachteten Datenbank bleibt gleich");
  assert.equal(await anzahl(leser, OBJEKTE_SQL), objekteVorher, "in der beobachteten Datenbank entsteht kein Objekt");
});

test("Nach schliessen steht die Sitzung der Quelle nicht mehr in pg_stat_activity, auch wenn sich zuletzt nichts mehr geaendert hat", { timeout: ZEITGRENZE_MS }, async (t) => {
  const umgebung = await mitSperrDatenbank(t);
  if (!umgebung) return;
  const { db, leser } = umgebung;
  const quelle = await sperrAenderungen(t, db.adresse);
  assert.equal(await anzahl(leser, SITZUNG_DA_SQL, [quelle.pid]), 1, "vor schliessen laeuft die Sitzung der Quelle");
  await quelle.schliessen();
  assert.equal(await anzahl(leser, SITZUNG_DA_SQL, [quelle.pid]), 0, "nach schliessen ist die Sitzung der Quelle beendet");
});

test("Bricht die Beobachtung der Quelle ab, meldet sie das, und die Bedingung von bisWartende wirft sofort mit der Ursache", { timeout: ZEITGRENZE_MS }, async (t) => {
  const umgebung = await mitSperrDatenbank(t);
  if (!umgebung) return;
  const quelle = await sperrAenderungen(t, umgebung.db.adresse);
  const meldungen = mitschreiben(quelle);
  const abgebrochen = assert.rejects(bisWartende(t, { sperren: quelle }, 1), /Sperr-Quelle fuer Datenbank .* hat ihre Beobachtung abgebrochen/, "ein Abbruch der Beobachtung beendet das Warten mit der Ursache");
  await mitVerbindung(process.env[POSTGRES_VARIABLE], (verwaltung) => verwaltung.query("SELECT pg_terminate_backend($1)", [quelle.pid]));
  await abgebrochen;
  assert.ok(meldungen.at(-1) instanceof Error, "die Quelle meldet den Abbruch als Aenderung");
  await assert.rejects(quelle.lesen(), /abgebrochen/, "jede weitere Lesung wirft den Abbruch");
});
