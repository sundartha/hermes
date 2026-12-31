import { test, after } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { BASE_ENV } from "../helpers.js";
import { testdatenbankAenderungen } from "../gemeinsam/testdatenbank-instanz.js";
import { pgSpeicherUmgebung } from "../gemeinsam/pg-start-umgebung.js";
import { setzeFrist } from "../gemeinsam/frist-setzen.js";
import { sitzungsSperre } from "../gemeinsam/sitzungs-sperre.js";
import { CONVERSATION_FAILED_UNVERIFIED_ORIGINATION } from "../fixtures/elevenlabs-conversations.js";
import { aufraeumenVormerken, vorlage } from "../testdatenbank.js";
import { poolAufTestdatenbank, serverImportieren, zwischenAusleihen } from "../abrechnung/server-mit-testdatenbank.js";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";

const MANDANT = "t_abfrage_boot";
const ANRUF = "call_abfrage_boot";
const ANRUF_FEHLER = "call_abfrage_fehler";
const ANRUF_NEU = "call_abfrage_neu";
const ANRUF_KETTE = "call_abfrage_kette";
const ANRUF_WEG = "call_abfrage_weg";
const EL_BASIS = "https://el.abfrage-boot.invalid";
const FRIST_BIS_ABRUF_MS = 10_000;
const ZEITGRENZE_MS = 120_000;
const ABFRAGE_FRIST_MS = 60_000;
const FEHLER_ZEILE = `[fristen] Abfrage-Frist schreiben fehlgeschlagen: ${ANRUF_FEHLER} `;

function umgebungSetzen() {
  Object.assign(process.env, BASE_ENV, pgSpeicherUmgebung("postgres://abfrage-boot-attrappe.invalid/hermes"), {
    SESSION_SECRET: "abfrage-boot-signierwert",
    TELNYX_API_KEY: "KEYtest-abfrage-boot",
    TELNYX_API_BASE: "https://telnyx.abfrage-boot.invalid",
    TELNYX_ACCOUNT_SID: "AC_abfrage_boot",
    FRISTEN_TAKT_MS: "40",
    ELEVENLABS_API_KEY: "el-abfrage-boot",
    ELEVENLABS_API_BASE: EL_BASIS,
    ELEVENLABS_RESULT_POLL_MS: "60000",
  });
}

async function datenbankAnlegen(storeHolen) {
  const anlegen = aufraeumenVormerken(storeHolen);
  const db = await anlegen(await vorlage("leer", async () => {}, []));
  await db.exec(`CREATE ROLE abfrage_boot_app NOSUPERUSER NOBYPASSRLS CREATEROLE;
    GRANT CREATE, USAGE ON SCHEMA public TO abfrage_boot_app;
    SET ROLE abfrage_boot_app;`);
  const ausleihen = sitzungsSperre();
  poolAufTestdatenbank(db, { ausleihen });
  return zwischenAusleihen(db, ausleihen);
}

const alsMandant = (db, arbeit) =>
  db.transaction(async (tx) => {
    await tx.query("SELECT set_config('app.current_tenant', $1, true)", [MANDANT]);
    return arbeit((anweisung, parameter) => tx.query(anweisung, parameter));
  });

const imMandanten = (db, anweisung, parameter = []) => alsMandant(db, async (sql) => (await sql(anweisung, parameter)).rows);

const fristVon = async (db, id) =>
  (await imMandanten(db, "SELECT (SELECT faellig_um FROM anruf_frist WHERE call_id = $1 AND art = 'abfrage') AS frist, now() AS jetzt", [id]))[0];

const fremderAnruf = (db, id) =>
  alsMandant(db, async (sql) => {
    await sql(
      `INSERT INTO call (id, tenant_id, stream_token, direction, status, started_at, answered_at, provider, max_duration_s,
         elevenlabs_conversation_id)
       VALUES ($1, $2, $3, 'inbound', 'active', now()::text, to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
         'telnyx', 600, $4)`,
      [id, MANDANT, `tok_${id}`, `conv_${id}`],
    );
    await setzeFrist(sql, { callId: id, art: "abfrage", inZeit: "-1 minute" });
  });

async function beenden(db, id) {
  await imMandanten(db, "UPDATE call SET status = 'completed' WHERE id = $1", [id]);
  const gespiegelt = await store.leseCallUngebunden(id);
  if (gespiegelt) gespiegelt.status = "completed";
}

const abrufeVon = (id) => abrufe.filter((konversation) => konversation === `conv_${id}`).length;

const abgerufen = (t, bedingung) => warteBis(t, { quellen: [abrufMeldungen] }, bedingung);

async function einenTaktAbwarten(t, id) {
  await fremderAnruf(db, id);
  await abgerufen(t, () => abrufeVon(id) > 0);
  await beenden(db, id);
}

let store = null;
const fehlerzeilen = [];
const abrufe = [];
const abrufMeldungen = new EventEmitter();
const fristenBeimAbruf = [];
umgebungSetzen();
const { warteBis } = await import("../pg-helpers.js");
const { offeneArbeitAbwarten } = await import("../../src/utils/eingang.ts");
const db = await datenbankAnlegen(() => store);
const echtesError = console.error.bind(console);
console.error = (...teile) => {
  fehlerzeilen.push(teile.map(String).join(" "));
  echtesError(...teile);
};
globalThis.fetch = async (url) => {
  const ziel = new URL(String(url));
  if (ziel.origin !== EL_BASIS) throw new Error(`Testaufbau: kein Zugriff nach außen (${ziel.origin}${ziel.pathname})`);
  const konversation = ziel.pathname.split("/").at(-1);
  if (konversation === `conv_${ANRUF}`) fristenBeimAbruf.push(await fristVon(db, ANRUF));
  abrufe.push(konversation);
  abrufMeldungen.emit("aenderung", "abruf");
  const antwort =
    konversation === `conv_${ANRUF_NEU}` && abrufe.filter((eintrag) => eintrag === konversation).length === 1
      ? CONVERSATION_FAILED_UNVERIFIED_ORIGINATION
      : { status: "in-progress", transcript: [], metadata: {} };
  return new Response(JSON.stringify(antwort), { status: 200 });
};
store = await import("../../src/store/eingang.js");
await store.oeffneSpeicher();
const { legeMandantAn, legeNummernAn } = await import("../pg-helpers.js");
await legeMandantAn(db, MANDANT, { kycLevel: "card", ownerName: "Abfrage Boot", ...kontingentSaat() });
await db.query("SELECT set_config('app.current_tenant', '', false)");
await db.transaction((tx) =>
  legeNummernAn(tx, {
    numbers: [{
      id: "num_abfrage_boot",
      tenantId: MANDANT,
      e164: "+4915799990061",
      provider: "telnyx",
      status: "active",
      providerNumberId: "pnum_abfrage_boot",
      country: "DE",
    }],
  }),
);
await db.exec(`CREATE FUNCTION abfrage_fehler() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'schreiben verweigert'; END $$ LANGUAGE plpgsql;
  CREATE TRIGGER abfrage_fehler BEFORE UPDATE OF faellig_um ON anruf_frist FOR EACH ROW
  WHEN (NEW.call_id = '${ANRUF_FEHLER}' AND NEW.art = 'abfrage' AND NEW.faellig_um IS DISTINCT FROM OLD.faellig_um)
  EXECUTE FUNCTION abfrage_fehler();
  CREATE FUNCTION abfrage_weg() RETURNS trigger AS $$ BEGIN
    PERFORM set_config('app.current_tenant', NEW.tenant_id, true);
    DELETE FROM call WHERE id = NEW.call_id;
    RETURN NULL;
  END $$ LANGUAGE plpgsql;
  CREATE TRIGGER abfrage_weg AFTER UPDATE OF lease_bis ON anruf_frist FOR EACH ROW
  WHEN (NEW.call_id = '${ANRUF_WEG}' AND NEW.art = 'abfrage' AND NEW.lease_bis IS NOT NULL) EXECUTE FUNCTION abfrage_weg()`);
const server = await serverImportieren();
after(() => {
  server.closeAllConnections();
  server.close();
});

test("Kriterium 5: der Boot-Takt fragt die Abfrage eines Anrufs, den dieser Prozess nie gesehen hat, ohne Neuaufbau an; die Frist steht beim Abruf schon in der Zukunft, danach auf jetzt plus Abruf-Frist plus Uebernahmezeit, und es folgt keine zweite Abfrage", { timeout: ZEITGRENZE_MS }, async (t) => {
  await fremderAnruf(db, ANRUF);
  await abgerufen(t, () => abrufe.includes(`conv_${ANRUF}`));
  await einenTaktAbwarten(t, "sonde_a");
  await einenTaktAbwarten(t, "sonde_b");
  const { frist, jetzt } = await fristVon(db, ANRUF);
  await beenden(db, ANRUF);
  assert.deepEqual(abrufe.filter((konversation) => konversation === `conv_${ANRUF}`), [`conv_${ANRUF}`]);
  assert.equal(fristenBeimAbruf.length, 1);
  assert.ok(fristenBeimAbruf[0].frist.getTime() > fristenBeimAbruf[0].jetzt.getTime());
  assert.ok(frist.getTime() > jetzt.getTime() + ABFRAGE_FRIST_MS - FRIST_BIS_ABRUF_MS, frist.toISOString());
  assert.ok(frist.getTime() <= jetzt.getTime() + ABFRAGE_FRIST_MS, frist.toISOString());
});

test("Kriterium 5: scheitert das Schreiben der Frist, steht der Fehler mit Anruf-ID im Log und der Abruf laeuft trotzdem", { timeout: ZEITGRENZE_MS }, async (t) => {
  await fremderAnruf(db, ANRUF_FEHLER);
  await abgerufen(t, () => abrufe.includes(`conv_${ANRUF_FEHLER}`));
  await beenden(db, ANRUF_FEHLER);
  assert.ok(fehlerzeilen.some((zeile) => zeile.startsWith(FEHLER_ZEILE)), fehlerzeilen.join("\n"));
});

const frischFaellig = async (db, id) => {
  await offeneArbeitAbwarten();
  await imMandanten(db, "UPDATE call SET status = 'active' WHERE id = $1", [id]);
  await alsMandant(db, (sql) => setzeFrist(sql, { callId: id, art: "abfrage", inZeit: "-1 minute" }));
};

test("Kriterium 5: fuehrt dieser Prozess die Abfrage-Kette eines Anrufs schon, startet der Boot-Takt bei erneut faelliger Frist genau eine zweite Abfrage", { timeout: ZEITGRENZE_MS }, async (t) => {
  await fremderAnruf(db, ANRUF_KETTE);
  await abgerufen(t, () => abrufeVon(ANRUF_KETTE) === 1);
  await frischFaellig(db, ANRUF_KETTE);
  await abgerufen(t, () => abrufeVon(ANRUF_KETTE) === 2);
  await einenTaktAbwarten(t, "sonde_c");
  await einenTaktAbwarten(t, "sonde_d");
  await beenden(db, ANRUF_KETTE);
  assert.equal(abrufeVon(ANRUF_KETTE), 2);
});

test("Kriterium 5: ist die Abfrage-Kette eines Anrufs in diesem Prozess zu Ende, fragt der Boot-Takt bei erneut faelliger Frist genau ein zweites Mal ab", { timeout: ZEITGRENZE_MS }, async (t) => {
  await fremderAnruf(db, ANRUF_NEU);
  await warteBis(t, { quellen: [testdatenbankAenderungen] }, async () => {
    const [gelesen] = await imMandanten(db, "SELECT status, billed_at FROM call WHERE id = $1", [ANRUF_NEU]);
    return (await store.leseCallUngebunden(ANRUF_NEU))?.status === "failed" && gelesen.billed_at !== null;
  });
  assert.equal(abrufeVon(ANRUF_NEU), 1);
  (await store.leseCall(ANRUF_NEU)).status = "active";
  await frischFaellig(db, ANRUF_NEU);
  await abgerufen(t, () => abrufeVon(ANRUF_NEU) === 2);
  await einenTaktAbwarten(t, "sonde_g");
  await einenTaktAbwarten(t, "sonde_h");
  await beenden(db, ANRUF_NEU);
  assert.equal(abrufeVon(ANRUF_NEU), 2);
});

test("Kriterium 5: ist der Anruf einer faelligen Abfrage beim Start der Abfrage schon aus der Datenbank verschwunden, fragt der Boot-Takt nicht an und meldet keinen Fehler", { timeout: ZEITGRENZE_MS }, async (t) => {
  await fremderAnruf(db, ANRUF_WEG);
  await einenTaktAbwarten(t, "sonde_e");
  await einenTaktAbwarten(t, "sonde_f");
  assert.deepEqual(await imMandanten(db, "SELECT id FROM call WHERE id = $1", [ANRUF_WEG]), []);
  assert.equal(abrufeVon(ANRUF_WEG), 0);
  assert.deepEqual(fehlerzeilen.filter((zeile) => zeile.includes(ANRUF_WEG)), []);
});
