import assert from "node:assert/strict";
import { test } from "node:test";
import pg from "pg";

import { bisZeitpunkt, mitSchritten } from "../../src/store/eingang.ts";
import { jetztMs, steuereTestUhr } from "../../src/utils/zeitquelle.ts";
import { mitVerbindung } from "../gemeinsam/postgres-datenbank.js";
import { starteWeiche } from "../gemeinsam/einfrierbare-leitung.js";
import { befuellteDatenbank } from "../last/bestand-welt.js";
import { legeNummernAn, makePgStore } from "../pg-helpers.js";

const GRENZE = { timeout: 60_000 };
const KUNDE = "kunde-a";
const NUMMER = "+12025550191";
const KURZE_EINZELFRIST_MS = 100;
const LANGE_EINZELFRIST_MS = 60_000;
const HOECHSTENS_LESEN = 200;
const RUNDEN_BIS_ALLES_ANGEKOMMEN = 10;
const OFFENE_ABFRAGEN_SQL = `SELECT query FROM pg_stat_activity
  WHERE datname = current_database() AND pid <> pg_backend_pid() AND state = 'active' AND query LIKE '%FROM ' || $1 || '%'`;

async function offeneAbfragen(verbindung, tabelle) {
  await verbindung.query("SELECT pg_stat_clear_snapshot()");
  return (await verbindung.query(OFFENE_ABFRAGEN_SQL, [tabelle])).rows;
}

async function nochLaufendeAbfragen(verbindung, tabelle) {
  let offene = await offeneAbfragen(verbindung, tabelle);
  for (let gelesen = 1; offene.length > 0 && gelesen < HOECHSTENS_LESEN; gelesen += 1) {
    await verbindung.query("SELECT pg_sleep(0.05)");
    offene = await offeneAbfragen(verbindung, tabelle);
  }
  return offene;
}

async function datenbankMitNummer(t) {
  const db = await befuellteDatenbank(t, [{ mandant: KUNDE, konten: [], anrufe: 0 }]);
  if (!db) return null;
  await mitVerbindung(db.adresse, async (verbindung) => {
    await verbindung.query("SELECT set_config('app.current_tenant', $1, false)", [KUNDE]);
    await legeNummernAn(verbindung, { numbers: [{ id: "num_a", tenantId: KUNDE, e164: NUMMER, provider: "telnyx", status: "active", country: "US" }] });
  });
  return db;
}

function speicherMitEinerVerbindung(t, adresse, einstellungenFristMs) {
  const pool = new pg.Pool({ connectionString: adresse, max: 1 });
  pool.on("error", () => {});
  pool.on("connect", (client) => client.on("error", () => {}));
  t.after(() => pool.end());
  const runner = mitSchritten({
    async withClient(arbeit) {
      const client = await pool.connect();
      let verworfen;
      try {
        return await arbeit({ query: (text, werte) => client.query(text, werte) }, (fehler) => {
          verworfen = fehler;
        });
      } finally {
        client.release(verworfen);
      }
    },
  });
  return { pool, speicher: makePgStore(runner, { einstellungenFristMs }) };
}

const mitGesperrterTabelle = (adresse, tabelle, arbeit) =>
  mitVerbindung(adresse, async (andere) => {
    await andere.query("BEGIN");
    await andere.query(`LOCK TABLE ${tabelle} IN ACCESS EXCLUSIVE MODE`);
    return arbeit(andere);
  });

async function rundenVergehen() {
  for (let runde = 0; runde < RUNDEN_BIS_ALLES_ANGEKOMMEN; runde += 1) await new Promise((fertig) => setImmediate(fertig));
}

for (const { was, tabelle, lesen } of [
  { was: "die Nummernsuche", tabelle: "number", lesen: (speicher) => speicher.numberRecordByE164(NUMMER) },
  { was: "das Lesen des Abo-Zustands", tabelle: "tenant", lesen: (speicher) => speicher.mandantSperreGelesen(KUNDE) },
  { was: "das Lesen von Tarif und Abrechnungszeitraum", tabelle: "tenant", lesen: (speicher) => speicher.tenantSubscription(KUNDE) },
]) {
  test(`Ist die Zeit zum Nachschlagen um, bricht die Datenbank ${was} ab, statt weiterzulaufen`, GRENZE, async (t) => {
    const db = await datenbankMitNummer(t);
    if (!db) return;
    const { speicher } = speicherMitEinerVerbindung(t, db.adresse, LANGE_EINZELFRIST_MS);

    await mitGesperrterTabelle(db.adresse, tabelle, async (andere) => {
      await assert.rejects(bisZeitpunkt(jetztMs() + 500, () => lesen(speicher)), { frist: true });

      assert.deepEqual(await nochLaufendeAbfragen(andere, tabelle), [], "die Abfrage wartet nach 10 Sekunden noch in der Datenbank");
    });
  });
}

test("Braucht die Nummernsuche länger als ihre Einzelfrist, aber nicht länger als die Zeit zum Nachschlagen, findet sie die Nummer", GRENZE, async (t) => {
  const db = await datenbankMitNummer(t);
  if (!db) return;
  const { speicher } = speicherMitEinerVerbindung(t, db.adresse, KURZE_EINZELFRIST_MS);

  const nummer = await mitGesperrterTabelle(db.adresse, "number", async (andere) => {
    const suche = bisZeitpunkt(jetztMs() + 20_000, () => speicher.numberRecordByE164(NUMMER));
    suche.catch(() => {});
    while ((await offeneAbfragen(andere, "number")).length === 0) t.signal.throwIfAborted();
    await andere.query("SELECT pg_sleep(0.5)");
    await andere.query("COMMIT");
    return suche;
  });

  assert.equal(nummer?.tenantId, KUNDE);
});

test("Braucht die Prüfung auf eine doppelte Meldung länger als die 1 Sekunde anderer Webhooks, aber nicht länger als die Zeit zum Nachschlagen, erkennt sie den Anruf", GRENZE, async (t) => {
  const db = await datenbankMitNummer(t);
  if (!db) return;
  const { speicher } = speicherMitEinerVerbindung(t, db.adresse, LANGE_EINZELFRIST_MS);
  const anruf = speicher.createCall({ direction: "inbound", from: "+12025550192", to: NUMMER, tenantId: KUNDE, provider: "telnyx", twilioSid: "CA_doppelt" });
  await speicher.persistCall(anruf.id);

  const gefunden = await mitGesperrterTabelle(db.adresse, "call", async (andere) => {
    const pruefung = bisZeitpunkt(jetztMs() + 20_000, () => speicher.leseCallUngebunden("CA_doppelt"));
    pruefung.catch(() => {});
    while ((await offeneAbfragen(andere, "call")).length === 0) t.signal.throwIfAborted();
    await andere.query("SELECT pg_sleep(1.5)");
    await andere.query("COMMIT");
    return pruefung;
  });

  assert.equal(gefunden?.id, anruf.id);
});

test("Antwortet die Datenbank gar nicht mehr, gibt die Nummernsuche ihre Verbindung 1,5 Sekunden nach der Zeit zum Nachschlagen her", GRENZE, async (t) => {
  const db = await datenbankMitNummer(t);
  if (!db) return;
  const leitung = await starteWeiche(new URL(db.adresse));
  t.after(leitung.schliessen);
  const adresse = new URL(db.adresse);
  adresse.hostname = "127.0.0.1";
  adresse.port = String(leitung.port);
  const { pool, speicher } = speicherMitEinerVerbindung(t, adresse.href, LANGE_EINZELFRIST_MS);
  await pool.query("SELECT 'verbunden'");
  steuereTestUhr({ art: "anhalten" });

  leitung.einfrieren();
  const suche = bisZeitpunkt(jetztMs() + 10_000, () => speicher.numberRecordByE164(NUMMER));
  suche.catch(() => {});
  await rundenVergehen();
  steuereTestUhr({ art: "vorstellen", ms: 10_000 });
  await assert.rejects(suche, { frist: true });
  steuereTestUhr({ art: "vorstellen", ms: 1_500 });
  await rundenVergehen();

  assert.equal(pool.totalCount, 0, "die tote Verbindung ist weggeworfen");
});
