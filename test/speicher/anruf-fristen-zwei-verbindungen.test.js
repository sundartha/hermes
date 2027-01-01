import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";

import pg from "pg";

import { ROOT } from "../helpers.js";
import { POSTGRES_VARIABLE } from "../gemeinsam/postgres-datenbank.js";
import { kindUmgebung } from "../gemeinsam/kind-umgebung.mjs";
import { pgSpeicherKonfiguration, pgSpeicherUmgebung } from "../gemeinsam/pg-start-umgebung.js";
import { skriptLauf } from "../gemeinsam/skript-lauf.js";
import { oeffneSpeicherAn } from "../gemeinsam/speicher-oeffnen.js";
import { sperrAenderungen } from "../gemeinsam/sperr-aenderungen.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";
import { importNachKonfiguration } from "../gemeinsam/umgebung-import.js";
import { warteBis } from "../pg-helpers.js";

const ZEITGRENZE_MS = 240_000;
const A = "t_zv_a";
const ZIEL = "+4915112340003";
const ABSENDER = "+15005550006";
const LEASE_MS = 60_000;
const SOFORT_ABGELAUFEN_MS = 1;
const LIMIT = 10;
const DAUER_S = 60;
const ZWEI_STUNDEN_MS = 2 * 60 * 60 * 1_000;
const ZUKUNFT = "2099-01-01T00:00:00.000Z";
const FRUEHER = "2098-01-01T00:00:00.000Z";

const KONTEXT_SQL = "SELECT set_config('app.current_tenant', $1, false)";
const ENDE_SQL = "UPDATE call SET status = 'completed', ended_at = now()::text WHERE tenant_id = $1 AND id = $2 AND status = 'active'";
const UHR_SQL = "SELECT (extract(epoch FROM clock_timestamp()) * 1000)::float8 AS ms";
const ZEILEN_SQL = "SELECT art FROM anruf_frist WHERE call_id = $1 ORDER BY art";
const ZEILE_SPERREN_SQL = "SELECT call_id FROM anruf_frist WHERE call_id = $1 AND art = $2 FOR UPDATE";
const STATUS_SQL = "SELECT status FROM call WHERE id = $1";
const ANLEGEN_ANHALTEN_SQL = "LOCK TABLE call IN SHARE ROW EXCLUSIVE MODE";
const RUNDEN_FUER_VORSCHNELLE_SETZER = 50;

const KIND_SKRIPT = `const { oeffneSpeicherAn } = await import("./test/gemeinsam/speicher-oeffnen.js");
const speicher = await oeffneSpeicherAn(await import("./src/store/eingang.js"));
const treffer = await speicher.faelligeFristen({ art: "hoechstdauer", limitJeMandant: ${LIMIT}, leaseMs: Number(process.env.FRIST_LEASE_MS) });
process.stdout.write("ERGEBNIS:" + JSON.stringify(treffer));
process.exit(0);`;

async function instanzHolt(adresse, leaseMs = LEASE_MS) {
  const { status, stdout, ausgabe } = await skriptLauf("Abfrage fälliger Fristen", [process.execPath, "--input-type=module", "-e", KIND_SKRIPT], {
    cwd: ROOT,
    env: kindUmgebung({ NODE_ENV: "test", FRIST_LEASE_MS: String(leaseMs), ...pgSpeicherUmgebung(adresse) }),
  });
  assert.equal(status, 0, ausgabe);
  return JSON.parse(stdout.split("ERGEBNIS:").at(-1));
}

async function verbinde(adresse, t) {
  const verbindung = new pg.Client({ connectionString: adresse });
  verbindung.on("error", () => {});
  await verbindung.connect();
  await verbindung.query(KONTEXT_SQL, [A]);
  t.after(() => verbindung.end().catch(() => {}));
  return verbindung;
}

const erledigt = (versprechen) => {
  const stand = { fertig: false, quelle: new EventEmitter() };
  const melden = (fehler) => {
    stand.fertig = true;
    stand.quelle.emit("aenderung");
    return fehler;
  };
  stand.ergebnis = versprechen.then(() => melden(null), melden);
  return stand;
};

async function aufbau(t) {
  const db = await echteDatenbankMitRolle(t);
  if (!db) return null;
  assert.deepEqual(await instanzHolt(db.adresse), []);
  const verwaltung = await verbinde(db.adresse, t);
  await verwaltung.query("INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)", [A]);
  const [modul, uhr] = await importNachKonfiguration(
    {},
    { store: pgSpeicherKonfiguration(db.adresse) },
    () => import("../../src/store/eingang.js"),
    () => import("../../src/utils/zeitquelle.ts"),
  );
  const speicher = await oeffneSpeicherAn(modul);
  const datenbankJetzt = async () => {
    const { rows } = await verwaltung.query(UHR_SQL);
    return rows[0].ms;
  };
  const uhrAuf = (ms) => {
    uhr.steuereTestUhr({ art: "anhalten" });
    uhr.steuereTestUhr({ art: "vorstellen", ms: ms - uhr.jetztMs() });
  };
  const abgehobenerAnruf = async (vorMs = 0) => {
    const jetzt = await datenbankJetzt();
    uhrAuf(jetzt);
    const call = speicher.createCall({ direction: "outbound", from: ABSENDER, to: ZIEL, goal: "Termin", tenantId: A, maxDurationS: DAUER_S });
    await speicher.persistCall(call.id);
    uhrAuf(jetzt - vorMs);
    await speicher.markAnswered(call.id);
    await speicher.vorspannZustand.anlegen({ tenantId: A, callId: call.id, token: `tok_${call.id}`, text: "Hallo", ttlMs: ZWEI_STUNDEN_MS });
    uhrAuf(jetzt);
    return call.id;
  };
  const zeilen = async (callId) => {
    const { rows } = await verwaltung.query(ZEILEN_SQL, [callId]);
    return rows.map((zeile) => zeile.art);
  };
  const sperren = await sperrAenderungen(t, db.adresse);
  const wartende = async () => {
    const { sitzungen } = await sperren.lesen();
    return sitzungen.filter((sitzung) => sitzung.wartet).length;
  };
  const bis = (u, zusatz, bedingung) => warteBis(u, { quellen: [sperren, ...zusatz] }, bedingung);
  return { db, verwaltung, speicher, abgehobenerAnruf, zeilen, wartende, bis };
}

test("Kriterium 4 und 6 auf echtem Postgres: zwei Instanzen, Lease-Ablauf, Setzer und Anrufende gleichzeitig", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!process.env[POSTGRES_VARIABLE]) return;
  const umgebung = await aufbau(t);
  if (!umgebung) return;
  const { db, verwaltung, speicher, abgehobenerAnruf, zeilen, wartende, bis } = umgebung;
  const ueberfaellig = () => abgehobenerAnruf(ZWEI_STUNDEN_MS);
  const holen = async (callId) => {
    const treffer = await speicher.faelligeFristen({ art: "hoechstdauer", limitJeMandant: LIMIT, leaseMs: LEASE_MS });
    return treffer.find((eintrag) => eintrag.callId === callId);
  };

  await t.test("Kriterium 4: zwei Instanzen holen dieselbe faellige Frist gleichzeitig, genau eine bekommt sie, und waehrend ihrer Lease bekommt sie keine dritte", async () => {
    const callId = await ueberfaellig();
    const [erste, zweite] = await Promise.all([instanzHolt(db.adresse), instanzHolt(db.adresse)]);
    const bekommen = [...erste, ...zweite].filter((eintrag) => eintrag.callId === callId);
    assert.equal(bekommen.length, 1, `genau eine Instanz darf die Frist bekommen, bekommen haben sie ${bekommen.length}`);
    assert.equal(bekommen[0].versuche, 1);
    assert.equal(await holen(callId), undefined, "vor Ablauf der Lease darf keine andere Instanz die Frist bekommen");
  });

  await t.test("Kriterium 4: stirbt die haltende Instanz, bekommt die andere die Frist nach Ablauf der Lease, mit zwei Versuchen", async () => {
    const callId = await ueberfaellig();
    const gestorben = await instanzHolt(db.adresse, SOFORT_ABGELAUFEN_MS);
    const gehalten = gestorben.filter((eintrag) => eintrag.callId === callId);
    assert.deepEqual(gehalten.map((eintrag) => eintrag.versuche), [1]);
    const uebernommen = await holen(callId);
    assert.ok(uebernommen, "nach Ablauf der Lease muss die andere Instanz die Frist bekommen");
    assert.equal(uebernommen.versuche, 2);
  });

  const SETZER = {
    setzeHoechstdauerFrist: (faelligAt) => ({ faelligAt, maxDurationS: DAUER_S }),
    setzeGeldFrist: (faelligAt) => ({ faelligAt }),
    setzeAbfrageFrist: (faelligAt) => ({ faelligAt }),
    setzeUebergabeFrist: (faelligAt) => ({ faelligAt }),
    setzeVorspannFrist: (faelligAt) => ({ faelligAt, frist: "klingel" }),
  };
  const ART = {
    setzeHoechstdauerFrist: "hoechstdauer",
    setzeGeldFrist: "geld",
    setzeAbfrageFrist: "abfrage",
    setzeUebergabeFrist: "uebergabe",
    setzeVorspannFrist: "klingel",
  };
  const setze = (name, callId, faelligAt) => speicher[name]({ callId, tenantId: A, ...SETZER[name](faelligAt) });

  for (const name of Object.keys(SETZER)) {
    await t.test(`Kriterium 6 ${name}: das Anrufende ist zuerst dran, der Setzer wartet; danach hat der beendete Anruf keine Frist und beide laufen ohne Fehler`, async (u) => {
      const callId = await abgehobenerAnruf();
      const ende = await verbinde(db.adresse, u);
      await ende.query("BEGIN");
      await ende.query(ENDE_SQL, [A, callId]);
      const setzer = erledigt(setze(name, callId, FRUEHER));
      await bis(u, [setzer.quelle], async () => setzer.fertig || (await wartende()) >= 1);
      await ende.query("COMMIT");
      assert.equal(await setzer.ergebnis, null);
      assert.deepEqual(await zeilen(callId), [], "ein beendeter Anruf darf keine Frist mehr haben");
    });

    await t.test(`Kriterium 6 ${name}: der Setzer ist zuerst dran, das Anrufende wartet; danach hat der beendete Anruf keine Frist und beide laufen ohne Fehler`, async (u) => {
      const callId = await abgehobenerAnruf();
      const art = ART[name];
      if (!(await zeilen(callId)).includes(art)) await setze(name, callId, ZUKUNFT);
      const halter = await verbinde(db.adresse, u);
      const ende = await verbinde(db.adresse, u);
      await halter.query("BEGIN");
      assert.equal((await halter.query(ZEILE_SPERREN_SQL, [callId, art])).rows.length, 1);
      const setzer = erledigt(setze(name, callId, FRUEHER));
      await bis(u, [setzer.quelle], async () => setzer.fertig || (await wartende()) >= 1);
      const beendet = erledigt(ende.query(ENDE_SQL, [A, callId]));
      await bis(u, [beendet.quelle], async () => beendet.fertig || (await wartende()) >= 2);
      await halter.query("COMMIT");
      assert.equal(await setzer.ergebnis, null);
      assert.equal(await beendet.ergebnis, null);
      assert.deepEqual((await verwaltung.query(STATUS_SQL, [callId])).rows, [{ status: "completed" }]);
      assert.deepEqual(await zeilen(callId), [], "ein beendeter Anruf darf keine Frist mehr haben");
    });
  }

  const JE_ANRUF = Object.keys(SETZER).filter((name) => name !== "setzeVorspannFrist");
  const ZEITPUNKTE = [
    { wann: "bevor jemand auf das Anlegen wartet", bestaetigungZuerst: false },
    { wann: "während schon auf das Anlegen gewartet wird", bestaetigungZuerst: true },
  ];

  for (const { wann, bestaetigungZuerst } of ZEITPUNKTE) {
    await t.test(`Hängt das Anlegen eines Anrufs und werden seine Fristen gesetzt, ${wann}, stehen sie danach alle in der Datenbank`, async (u) => {
      const halter = await verbinde(db.adresse, u);
      await halter.query("BEGIN");
      await halter.query(ANLEGEN_ANHALTEN_SQL);
      const { id: callId } = speicher.createCall({ direction: "outbound", from: ABSENDER, to: ZIEL, goal: "Termin", tenantId: A, maxDurationS: DAUER_S });
      const bestaetige = () => erledigt(speicher.persistCall(callId));
      const frueh = bestaetigungZuerst ? bestaetige() : null;
      await bis(u, [], async () => (await wartende()) >= 1);
      const setzer = JE_ANRUF.map((name) => erledigt(setze(name, callId, ZUKUNFT)));
      for (let runde = 0; runde < RUNDEN_FUER_VORSCHNELLE_SETZER; runde += 1) await verwaltung.query("SELECT 1");
      await halter.query("COMMIT");
      assert.equal(await (frueh ?? bestaetige()).ergebnis, null);
      assert.deepEqual(await Promise.all(setzer.map((eintrag) => eintrag.ergebnis)), JE_ANRUF.map(() => null));
      const gespeichert = await zeilen(callId);
      const verloren = JE_ANRUF.map((name) => ART[name]).filter((art) => !gespeichert.includes(art));
      assert.deepEqual(verloren, [], "eine während des Anlegens gesetzte Frist ist verloren gegangen");
    });
  }
});
