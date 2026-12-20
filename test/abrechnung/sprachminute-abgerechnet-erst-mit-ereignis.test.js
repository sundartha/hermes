import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { STDIN_FUER_ELTERNWAECHTER } from "../gemeinsam/elternwaechter.mjs";
import { STRIPE_LESEN_SCHLUESSEL, STRIPE_ROUTEN_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { kindUmgebung } from "../gemeinsam/kind-umgebung.mjs";
import { pgStartUmgebung } from "../gemeinsam/pg-start-umgebung.js";
import { BASE_ENV, OWNER_TEST_NUMBER, ROOT, elFakeFuerStart } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, legeMandantAn, makePgStoreMitSperre, makePgTestStore } from "../pg-helpers.js";
import { neuePglite } from "../pglite-helfer.js";
import { kindAnbinden } from "./nachbuchlauf-hilfen.js";

const MANDANT = "tenant_sprachminute";
const ZIEL = "+4915199999999";
const ABSENDER = "+4915112345678";
const ANGENOMMEN = "2026-09-15T07:55:00.000Z";
const BEENDET = "2026-09-15T08:00:00.000Z";
const MINUTEN = 5;
const KEINE_CENT = 0;
const ZEITGRENZE_MS = 120_000;
const GUTFALL_ANTWORT = { status: 200, text: "OK" };
const ENDE_FEHLER_LOG = "[max-duration] Terminalisierung fehlgeschlagen: Datenbank weg";
const abrechnungLog = (callId) => `[terminateAndBillCall] Settlement fehlgeschlagen (call=${callId}): Nutzungsereignis nicht gespeichert`;
const KIND_SKRIPT = "test/abrechnung/hermes-aus-datenbankabzug-kind.js";
const DATENBANK_ADRESSE = "postgres://sprachminute.invalid/hermes";
const GESPERRTE_ADRESSE = "http://127.0.0.1:9";

const FEHLER_FUNKTION_SQL = `CREATE FUNCTION schreiben_weg() RETURNS trigger LANGUAGE plpgsql AS $$
  BEGIN RAISE EXCEPTION 'Datenbank weg'; END $$`;
const STOERUNG = Object.freeze({
  ereignis: {
    an: "CREATE TRIGGER ereignis_weg BEFORE INSERT ON usage_event FOR EACH ROW EXECUTE FUNCTION schreiben_weg()",
    aus: "DROP TRIGGER ereignis_weg ON usage_event",
  },
  abgerechnet: {
    an: `CREATE TRIGGER marke_weg BEFORE UPDATE ON call FOR EACH ROW
      WHEN (NEW.billed_at IS NOT NULL AND OLD.billed_at IS NULL) EXECUTE FUNCTION schreiben_weg()`,
    aus: "DROP TRIGGER marke_weg ON call",
  },
});
const ZEILEN_SQL = `SELECT id, kind, call_id, quantity::int AS quantity, cost_cents::int AS cost_cents
  FROM usage_event WHERE tenant_id = $1 ORDER BY id`;
const ANRUF_SQL = `SELECT ended_at IS NOT NULL AS beendet, billed_at IS NOT NULL AS abgerechnet,
  estimated_cost_cents::int AS kosten FROM call WHERE tenant_id = $1 AND id = $2`;
const STATUS_SQL = "SELECT status FROM call WHERE tenant_id = $1 AND id = $2";
const ZEITEN_SQL = "SELECT answered_at, ended_at FROM call WHERE tenant_id = $1 AND id = $2";
const MS_JE_MINUTE = 60_000;
const STOERUNG_DAUER_MS = 5 * MS_JE_MINUTE;
const STATUS_MELDUNG = "2026-09-15T07:56:01.000Z";
const MINUTEN_BIS_STATUS_MELDUNG = 2;
const NUTZUNG_SQL = "SELECT COALESCE(sum(spend_month_cost_cents), 0)::int AS cent FROM usage WHERE tenant_id = $1";
const MELDUNGEN_SQL = "SELECT count(*)::int AS anzahl FROM notification WHERE tenant_id = $1 AND call_id = $2";
const ALTBESTAND_ENDE_SQL = "UPDATE call SET status = 'completed', ended_at = $2 WHERE id = $1";
const MANDANT_SQL = `INSERT INTO tenant (id, status, owner_name, first_name, kyc_level)
  VALUES ($1, 'active', 'Mandant Test', 'Mandant', 'card')`;

async function anrufAnlegen({ speicher, db }, { angenommen, beendet }) {
  speicher.load().numbers.push({ id: "num_sprachminute", ...OWNER_TEST_NUMBER, tenantId: BOOTSTRAP_TENANT_ID, status: "active", providerNumberId: null });
  speicher.save();
  const call = speicher.createCall({ direction: "outbound", from: ABSENDER, to: ZIEL, goal: "Test", tenantId: MANDANT, provider: "telnyx" });
  call.answeredAt = angenommen;
  await speicher.persistCall(call.id);
  await speicher.drainFlushes();
  if (beendet) {
    await db.query("SELECT set_config('app.current_tenant', $1, false)", [MANDANT]);
    await db.query(ALTBESTAND_ENDE_SQL, [call.id, BEENDET]);
  }
  return call.id;
}

async function abzugMitAnruf({ angenommen = ANGENOMMEN, beendet = true } = {}) {
  const db = await neuePglite();
  await db.exec(`CREATE ROLE migrations_rolle NOLOGIN NOSUPERUSER NOBYPASSRLS;
    GRANT CREATE ON SCHEMA public TO migrations_rolle;
    SET ROLE migrations_rolle;`);
  const runner = { withClient: (arbeit) => arbeit({ query: (sql, werte) => db.query(sql, werte), exec: (sql) => db.exec(sql) }) };
  await makePgStoreMitSperre(runner).init();
  await db.query("SELECT set_config('app.current_tenant', $1, false)", [MANDANT]);
  await db.query(MANDANT_SQL, [MANDANT]);
  const speicher = makePgStoreMitSperre(runner);
  await speicher.init();
  const callId = await anrufAnlegen({ speicher, db }, { angenommen, beendet });
  await db.exec(FEHLER_FUNKTION_SQL);
  const ordner = fs.mkdtempSync(path.join(os.tmpdir(), "hermes-sprachminute-"));
  const abzug = path.join(ordner, "datenbank.tar");
  const inhalt = await db.dumpDataDir("none");
  fs.writeFileSync(abzug, Buffer.from(await inhalt.arrayBuffer()));
  return { ordner, abzug, callId };
}

async function beende(kind, signal) {
  if (kind.exitCode !== null || kind.signalCode !== null) return;
  const beendet = once(kind, "exit");
  kind.kill(signal);
  await beendet;
}

async function instanz(t, { ordner, abzug }, { zahlung = "true" } = {}) {
  const env = elFakeFuerStart(
    pgStartUmgebung(DATENBANK_ADRESSE, {
      PAYMENT_ENABLED: zahlung,
      STRIPE_SECRET_KEY: STRIPE_LESEN_SCHLUESSEL,
      STRIPE_WEBHOOK_SECRET: STRIPE_ROUTEN_GEHEIMNIS,
      STRIPE_API_BASE: GESPERRTE_ADRESSE,
      NUMBER_SETUP_FEE_CENTS: "100",
      STRIPE_STARTER_PRICE_ID: "price_starter_sprachminute",
      STRIPE_BUSINESS_PRICE_ID: "price_business_sprachminute",
      VOICE_TARIFF_DOMESTIC_CENTS: "20",
      VOICE_TARIFF_DEFAULT_CENTS: "20",
      DATA_DIR: ordner,
    }),
  );
  const kind = spawn(process.execPath, [KIND_SKRIPT, abzug], {
    cwd: ROOT,
    env: kindUmgebung({ ...BASE_ENV, ...env }),
    stdio: [STDIN_FUER_ELTERNWAECHTER, "pipe", "pipe", "ipc"],
  });
  t.after(() => beende(kind, "SIGTERM"));
  const anbindung = kindAnbinden(kind);
  const port = await anbindung.port(t);
  return {
    port,
    ausgabe: {
      get text() {
        return anbindung.ausgabe();
      },
    },
    warteBis: anbindung.warteBis,
    auftrag: anbindung.auftrag,
    hartBeenden: () => beende(kind, "SIGKILL"),
  };
}

const lese = (hermes, text, werte) => hermes.auftrag({ art: "lies", mandant: MANDANT, text, werte });

const meldungen = async (hermes, callId) => (await lese(hermes, MELDUNGEN_SQL, [MANDANT, callId]))[0].anzahl;

const statusCompleted = (hermes, callId) =>
  abrufMitFrist(`http://127.0.0.1:${hermes.port}/voice/status?callId=${callId}`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ CallStatus: "completed" }).toString(),
  });

async function abschliessen(t, hermes, callId) {
  const vorher = await meldungen(hermes, callId);
  const antwort = await statusCompleted(hermes, callId);
  const gelesen = { status: antwort.status, text: await antwort.text() };
  await hermes.warteBis(t, async () => (await meldungen(hermes, callId)) !== vorher);
  return gelesen;
}

async function abschliessenBisFehler(t, hermes, callId) {
  const antwort = await statusCompleted(hermes, callId);
  const gelesen = { status: antwort.status, text: await antwort.text() };
  const gescheitert = () => {
    const logzeilen = hermes.ausgabe.text.split("\n");
    return logzeilen.includes(ENDE_FEHLER_LOG) || logzeilen.includes(abrechnungLog(callId));
  };
  await hermes.warteBis(t, gescheitert);
  return gelesen;
}

const zeilen = ({ hermes }) => lese(hermes, ZEILEN_SQL, [MANDANT]);
const anrufZeile = async ({ hermes, callId }) => (await lese(hermes, ANRUF_SQL, [MANDANT, callId]))[0];
const anrufStatus = async ({ hermes, callId }) => (await lese(hermes, STATUS_SQL, [MANDANT, callId]))[0].status;
const gebucht = async ({ hermes }) => (await lese(hermes, NUTZUNG_SQL, [MANDANT]))[0].cent;

const minutenZeile = ({ callId }) => ({
  id: `ue_voice_${callId}`,
  kind: "voice_minute",
  call_id: callId,
  quantity: MINUTEN,
  cost_cents: KEINE_CENT,
});

const abgerechnet = (wert) => ({ beendet: true, abgerechnet: wert, kosten: null });

async function ersterAbschluss(t, { stoerung, zahlung, angenommen, beendet } = {}) {
  const lauf = await abzugMitAnruf({ angenommen, beendet });
  const hermes = await instanz(t, lauf, { zahlung });
  if (stoerung) await hermes.auftrag({ art: "fuehreAus", text: stoerung.an });
  const antwort = await abschliessen(t, hermes, lauf.callId);
  return { ...lauf, hermes, antwort };
}

async function zweiterAbschluss(t, lauf, stoerung) {
  await lauf.hermes.auftrag({ art: "zieheAb", ziel: lauf.abzug });
  await lauf.hermes.hartBeenden();
  const neu = await instanz(t, lauf);
  await neu.auftrag({ art: "fuehreAus", text: stoerung.aus });
  const antwort = await abschliessen(t, neu, lauf.callId);
  return { ...lauf, hermes: neu, antwort };
}

test("Gutfall: das Minuten-Ereignis steht unter fester Id in der Tabelle und der Anruf ist abgerechnet", { timeout: ZEITGRENZE_MS }, async (t) => {
  const lauf = await ersterAbschluss(t);

  assert.deepEqual(lauf.antwort, GUTFALL_ANTWORT);
  assert.deepEqual(await zeilen(lauf), [minutenZeile(lauf)]);
  assert.deepEqual(await anrufZeile(lauf), abgerechnet(true));
  assert.equal(await gebucht(lauf), KEINE_CENT, "beim Auflegen wird keine Cent-Schätzung gebucht");
});

test("Scheitert das Schreiben des Ereignisses, ist keine Cent-Schätzung gebucht und der Anruf weder beendet noch abgerechnet", { timeout: ZEITGRENZE_MS }, async (t) => {
  const lauf = await abzugMitAnruf({ beendet: false });
  lauf.hermes = await instanz(t, lauf);
  await lauf.hermes.auftrag({ art: "fuehreAus", text: STOERUNG.ereignis.an });
  await lauf.hermes.auftrag({ art: "uhrStellen", zeitpunkt: STATUS_MELDUNG });
  lauf.antwort = await abschliessenBisFehler(t, lauf.hermes, lauf.callId);

  assert.deepEqual(lauf.antwort, GUTFALL_ANTWORT);
  assert.deepEqual(await zeilen(lauf), []);
  assert.deepEqual(await anrufZeile(lauf), { beendet: false, abgerechnet: false, kosten: null }, "ohne gespeichertes Ereignis ist auch das Ende nicht gespeichert");
  assert.equal(await anrufStatus(lauf), "active", "der Anruf zählt weiter als laufend");
  assert.equal(await gebucht(lauf), KEINE_CENT, "beim Auflegen wird keine Cent-Schätzung gebucht");
  const { text } = lauf.hermes.ausgabe;
  const logzeilen = text.split("\n");
  assert.ok(logzeilen.includes(ENDE_FEHLER_LOG), text);
  assert.ok(!logzeilen.includes(abrechnungLog(lauf.callId)), `ohne gespeichertes Ende läuft keine Abrechnung:\n${text}`);

  await lauf.hermes.auftrag({ art: "uhrVorstellen", ms: STOERUNG_DAUER_MS });
  await lauf.hermes.auftrag({ art: "fuehreAus", text: STOERUNG.ereignis.aus });
  await lauf.hermes.warteBis(t, async () => {
    const stand = await anrufZeile(lauf);
    return stand.beendet && stand.abgerechnet;
  });

  const [{ answered_at: angenommen, ended_at: ende }] = await lese(lauf.hermes, ZEITEN_SQL, [MANDANT, lauf.callId]);
  assert.equal(angenommen, ANGENOMMEN);
  assert.equal(ende, STATUS_MELDUNG, "das gespeicherte Ende ist der Zeitpunkt der gescheiterten Status-Meldung, nicht der Zeitpunkt der Heilung");
  assert.deepEqual(await zeilen(lauf), [{ ...minutenZeile(lauf), quantity: MINUTEN_BIS_STATUS_MELDUNG }], "nach der Heilung beendet der Nachholweg den Anruf und bucht genau ein Ereignis");
  assert.equal(await gebucht(lauf), KEINE_CENT, "auch beim Nachholen keine Cent-Schätzung");
});

test("Der zweite Abschluss nach hartem Neustart holt das Ereignis nach, ohne eine Cent-Schätzung zu buchen", { timeout: ZEITGRENZE_MS }, async (t) => {
  const lauf = await ersterAbschluss(t, { stoerung: STOERUNG.ereignis });

  const danach = await zweiterAbschluss(t, lauf, STOERUNG.ereignis);

  assert.deepEqual(danach.antwort, GUTFALL_ANTWORT);
  assert.deepEqual(await zeilen(danach), [minutenZeile(danach)]);
  assert.deepEqual(await anrufZeile(danach), abgerechnet(true));
  assert.equal(await gebucht(danach), KEINE_CENT, "beim Auflegen wird keine Cent-Schätzung gebucht");
});

test("Scheitert nur billed_at, legt der zweite Abschluss kein zweites Ereignis an und bucht nichts nach", { timeout: ZEITGRENZE_MS }, async (t) => {
  const lauf = await ersterAbschluss(t, { stoerung: STOERUNG.abgerechnet });
  assert.deepEqual(await zeilen(lauf), [minutenZeile(lauf)]);
  assert.deepEqual(await anrufZeile(lauf), abgerechnet(false));

  const danach = await zweiterAbschluss(t, lauf, STOERUNG.abgerechnet);

  assert.deepEqual(await zeilen(danach), [minutenZeile(danach)]);
  assert.deepEqual(await anrufZeile(danach), abgerechnet(true));
  assert.equal(await gebucht(danach), KEINE_CENT, "beim Auflegen wird keine Cent-Schätzung gebucht");
});

test("Bei abgeschalteter Zahlung entsteht das Sprachminuten-Ereignis, keine Cent-Schätzung ist gebucht und der Anruf abgerechnet", { timeout: ZEITGRENZE_MS }, async (t) => {
  const lauf = await ersterAbschluss(t, { zahlung: "false" });

  assert.deepEqual(await zeilen(lauf), [minutenZeile(lauf)], "auch mit PAYMENT_ENABLED=false schreibt das Anrufende das Sprachminuten-Ereignis");
  assert.deepEqual(await anrufZeile(lauf), abgerechnet(true));
  assert.equal(await gebucht(lauf), KEINE_CENT, "beim Auflegen wird keine Cent-Schätzung gebucht");
});

test("Ein Gespräch ohne Dauer erzeugt kein Ereignis und keine Buchung und gilt als abgerechnet", { timeout: ZEITGRENZE_MS }, async (t) => {
  const lauf = await ersterAbschluss(t, { angenommen: BEENDET });

  assert.deepEqual(await zeilen(lauf), []);
  assert.deepEqual(await anrufZeile(lauf), { beendet: true, abgerechnet: true, kosten: null });
  assert.equal(await gebucht(lauf), KEINE_CENT);
});

test("Ein zweites Erfassen derselben Ereignis-Id legt weder im Speicher noch in der Tabelle ein zweites Ereignis an", async () => {
  const { store, db } = await makePgTestStore();
  await legeMandantAn(store, MANDANT);
  await store.ensureTenant(MANDANT);
  await store.drainFlushes();
  const minute = { id: "ue_voice_call_doppelt", tenantId: MANDANT, callId: "call_doppelt", kind: "voice_minute", quantity: MINUTEN, costCents: KEINE_CENT };

  const anderes = store.recordUsageEvent({ ...minute, id: "ue_voice_call_anderer", callId: "call_anderer" });
  const erstes = store.recordUsageEvent(minute);
  const zweites = store.recordUsageEvent(minute);
  await store.drainFlushes();

  assert.equal(zweites, erstes);
  assert.deepEqual(store.load().usageEvents, [anderes, erstes]);
  await db.query("SELECT set_config('app.current_tenant', $1, false)", [MANDANT]);
  const { rows } = await db.query(ZEILEN_SQL, [MANDANT]);
  assert.deepEqual(
    rows.map((zeile) => zeile.id),
    ["ue_voice_call_anderer", "ue_voice_call_doppelt"],
  );
});
