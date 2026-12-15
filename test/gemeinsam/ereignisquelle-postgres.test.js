import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import pg from "pg";

import { starteAttrappe } from "../anrufe/attrappen-server.js";
import { starteAnrufstartAttrappe } from "../anrufe/elevenlabs-anrufstart-attrappe.js";
import { mitHermesAufPostgres, neueAnrufe, postgresAenderungen, postgresVorhanden } from "../anrufe/hermes-mit-postgres.js";
import { abrufMitFrist } from "./antwortfrist.mjs";
import { mitVerbindung, POSTGRES_VARIABLE } from "./echtes-postgres.js";
import { echteDatenbankMitRolle } from "./test-rolle.js";
import { warteBis } from "../pg-helpers.js";

const ZEITGRENZE_MS = 120_000;
const KANAL = "hermes_test_aenderung";
const EINTRAG_ID = 7;
const ZWEITER_EINTRAG_ID = 8;
const KEIN_EINTRAG_ID = -1;
const PRUEFUNGEN_BEIM_AUFRUF_UND_NACH_DER_MELDUNG = 2;
const BEENDEN_FRIST_MS = 5_000;
const WARTE_FRIST_MS = 10_000;
const ABBRUCH_DER_EL_WAHL = "Schritt EL-Wahl: Bedingung bis zur Zeitgrenze des Tests nicht erfuellt";
const HTTP_OK = 200;
const WARTESTELLEN = ["EL-Wahl", "leseAnruf"];
const START_PFAD = "/v1/convai/sip-trunk/outbound-call";
const WAHL_PFAD = "/v2/calls";
const EL_BEIN_ENDUNG = "-el";
const HTTP_ABGELEHNT = 422;
const HTTP_NICHT_BEREIT = 503;

async function verbunden(adresse) {
  const verbindung = new pg.Client({ connectionString: adresse });
  verbindung.on("error", () => {});
  await verbindung.connect();
  return verbindung;
}

async function kontrollHoerer(adresse) {
  const verbindung = await verbunden(adresse);
  const meldungen = [];
  const ereignisse = new EventEmitter();
  verbindung.on("notification", ({ payload }) => {
    meldungen.push(payload);
    ereignisse.emit("aenderung", "kontrolle");
  });
  await verbindung.query(`LISTEN ${KANAL}`);
  return { verbindung, meldungen, ereignisse };
}

function zaehleMeldungen(quelle) {
  const zaehler = { meldungen: 0 };
  quelle.on("aenderung", () => (zaehler.meldungen += 1));
  return zaehler;
}

async function mitTestdatenbank(t, arbeit) {
  const db = await echteDatenbankMitRolle(t);
  const schreiber = await verbunden(db.adresse);
  const leser = await verbunden(db.adresse);
  await schreiber.query("CREATE TABLE eintrag (id int PRIMARY KEY)");
  await schreiber.query("CREATE TABLE marke (id int PRIMARY KEY)");
  const kontrolle = await kontrollHoerer(db.adresse);
  const quelle = await postgresAenderungen(t, db.adresse);
  try {
    return await arbeit({ db, quelle, schreiber, leser, kontrolle });
  } finally {
    await quelle.schliessen();
    await Promise.allSettled([schreiber.end(), leser.end(), kontrolle.verbindung.end()]);
  }
}

function kontrolleHatGemeldet(t, kontrolle, anzahl) {
  return warteBis(t, { quellen: [kontrolle.ereignisse] }, () => kontrolle.meldungen.length >= anzahl);
}

function zaehlendeBedingungMitErsterPruefung(leser) {
  const erstePruefung = Promise.withResolvers();
  const lauf = { pruefungen: 0, erstePruefung: erstePruefung.promise };
  lauf.bedingung = async () => {
    lauf.pruefungen += 1;
    const { rows } = await leser.query("SELECT id FROM eintrag");
    erstePruefung.resolve();
    return rows[0]?.id;
  };
  return lauf;
}

test("echtes Postgres: schreibt eine andere Verbindung eine Zeile, endet warteBis mit dem Wert, nach genau 2 Pruefungen", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  await mitTestdatenbank(t, async ({ quelle, schreiber, leser }) => {
    const lauf = zaehlendeBedingungMitErsterPruefung(leser);
    const gewartet = warteBis(t, { quellen: [quelle] }, lauf.bedingung);
    await lauf.erstePruefung;
    await schreiber.query("INSERT INTO eintrag (id) VALUES ($1)", [EINTRAG_ID]);
    assert.equal(await gewartet, EINTRAG_ID, "warteBis endet mit dem Wert der Bedingung, sobald die Zeile geschrieben ist");
    assert.equal(lauf.pruefungen, PRUEFUNGEN_BEIM_AUFRUF_UND_NACH_DER_MELDUNG, "die Bedingung laeuft beim Aufruf und nach der einen Meldung");
  });
});

test("echtes Postgres: SELECT und UPDATE ohne Treffer melden nichts, erst das INSERT meldet", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  await mitTestdatenbank(t, async ({ quelle, schreiber, leser, kontrolle }) => {
    const lauf = zaehlendeBedingungMitErsterPruefung(leser);
    const gewartet = warteBis(t, { quellen: [quelle] }, lauf.bedingung);
    await lauf.erstePruefung;
    await schreiber.query("SELECT id FROM eintrag");
    await schreiber.query("UPDATE eintrag SET id = id WHERE id = $1", [KEIN_EINTRAG_ID]);
    await schreiber.query("INSERT INTO eintrag (id) VALUES ($1)", [EINTRAG_ID]);
    assert.equal(await gewartet, EINTRAG_ID);
    await schreiber.query("INSERT INTO marke (id) VALUES ($1)", [EINTRAG_ID]);
    await warteBis(t, { quellen: [kontrolle.ereignisse] }, () => kontrolle.meldungen.includes("marke"));
    assert.deepEqual(
      kontrolle.meldungen,
      ["eintrag", "marke"],
      "SELECT und UPDATE ohne Treffer melden nichts; es kommen nur die Meldungen der beiden INSERT in ihrer Reihenfolge",
    );
    assert.equal(lauf.pruefungen, PRUEFUNGEN_BEIM_AUFRUF_UND_NACH_DER_MELDUNG, "SELECT und UPDATE ohne Treffer loesen keine Pruefung aus");
  });
});

function trenneHoererDerQuelle(db) {
  const datenbank = new URL(db.adresse).pathname.slice(1);
  return mitVerbindung(process.env[POSTGRES_VARIABLE], (verwaltung) =>
    verwaltung.query(
      `SELECT pg_terminate_backend(pid, $3) FROM pg_stat_activity
       WHERE datname = $1 AND usename = current_user AND query = $2`,
      [datenbank, `LISTEN ${KANAL}`, BEENDEN_FRIST_MS],
    ),
  );
}

test("echtes Postgres: nach schliessen() und nach pg_terminate_backend meldet die Quelle nichts mehr", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  await mitTestdatenbank(t, async ({ db, quelle: geschlossene, schreiber, kontrolle }) => {
    const getrennte = await postgresAenderungen(t, db.adresse);
    const vorher = [zaehleMeldungen(geschlossene), zaehleMeldungen(getrennte)];
    await schreiber.query("INSERT INTO eintrag (id) VALUES ($1)", [EINTRAG_ID]);
    await warteBis(t, { quellen: [geschlossene, getrennte] }, () => vorher.every((zaehler) => zaehler.meldungen === 1));
    await geschlossene.schliessen();
    const { rows } = await trenneHoererDerQuelle(db);
    assert.deepEqual(rows.map((zeile) => zeile.pg_terminate_backend), [true], "genau die LISTEN-Verbindung der Quelle wird getrennt");
    await schreiber.query("INSERT INTO eintrag (id) VALUES ($1)", [ZWEITER_EINTRAG_ID]);
    await kontrolleHatGemeldet(t, kontrolle, 2);
    assert.deepEqual(
      vorher.map((zaehler) => zaehler.meldungen),
      [1, 1],
      "nach schliessen() und nach dem Trennen loest das INSERT kein Ereignis aus",
    );
  });
});

test("Anrufstart-Attrappe: eine beantwortete Anfrage meldet genau ein Ereignis, und warteBis auf starts().length === 1 endet", { timeout: ZEITGRENZE_MS }, async (t) => {
  const anbieter = await starteAnrufstartAttrappe({ t });
  t.after(() => anbieter.schliessen());
  const zaehler = zaehleMeldungen(anbieter.ereignisse);
  const gewartet = warteBis(t, { quellen: [anbieter.ereignisse] }, () => anbieter.starts().length === 1);
  const antwort = await abrufMitFrist(`${anbieter.url}${START_PFAD}`, { method: "POST", body: "{}" });
  assert.equal(antwort.status, HTTP_OK);
  await gewartet;
  assert.equal(zaehler.meldungen, 1, "die eine Anfrage meldet genau ein Ereignis");
});

function wartestellenDesAnrufs(anbieter, callId) {
  const stellen = anbieter.wartestellen().filter((stelle) => stelle.callId === callId);
  return WARTESTELLEN.every((name) => stellen.some((stelle) => stelle.name === name)) && stellen;
}

test("Hermes auf Postgres mit aenderungen: ein Anruf ueber POST /api/calls, warteBis sieht die Zeile, EL-Wahl und leseAnruf warten nur nach Meldungen", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  const anrufe = neueAnrufe();
  await mitHermesAufPostgres(t, { aenderungen: true }, async ({ srv, anbieter, sql, warteBis: warteAufHermes }) => {
    assert.equal((await anrufe.rufeAn(srv)).status, HTTP_OK);
    const anruf = await warteAufHermes(t, async () => (await sql("SELECT id FROM call")).rows[0]);
    const stellen = await warteAufHermes(t, () => wartestellenDesAnrufs(anbieter, anruf.id));
    for (const stelle of stellen) {
      assert.ok(
        stelle.pruefungen <= stelle.ereignisse + 1,
        `${stelle.name} prueft nur beim Aufruf und nach einer Meldung: ${JSON.stringify(stelle)}`,
      );
    }
  });
});

function istElWahl(anfrage, roh) {
  return anfrage.method === "POST" && anfrage.url === WAHL_PFAD && (JSON.parse(roh || "{}").command_id ?? "").endsWith(EL_BEIN_ENDUNG);
}

function antworteJson(antwort, status, koerper) {
  antwort.writeHead(status, { "content-type": "application/json" });
  antwort.end(JSON.stringify(koerper));
}

async function weiterleiten(ziel, { anfrage, roh, antwort }) {
  const weiter = await abrufMitFrist(`${ziel}${anfrage.url}`, {
    method: anfrage.method,
    headers: { "content-type": "application/json" },
    body: anfrage.method === "GET" ? undefined : roh,
  });
  antwort.writeHead(weiter.status, { "content-type": weiter.headers.get("content-type") ?? "application/json" });
  antwort.end(Buffer.from(await weiter.arrayBuffer()));
}

async function vorschaltungOhneElWahl(t) {
  const zustand = { ziel: null, elWahlAbgelehnt: false };
  const ereignisse = new EventEmitter();
  const vorschaltung = await starteAttrappe((anfrage, antwort) => {
    let roh = "";
    anfrage.on("data", (stueck) => (roh += stueck));
    anfrage.on("end", async () => {
      if (istElWahl(anfrage, roh)) {
        zustand.elWahlAbgelehnt = true;
        antworteJson(antwort, HTTP_ABGELEHNT, { errors: [{ detail: "EL-Bein abgelehnt" }] });
        return ereignisse.emit("aenderung", "vorschaltung");
      }
      if (!zustand.ziel) return antworteJson(antwort, HTTP_NICHT_BEREIT, { errors: [{ detail: "noch kein Ziel" }] });
      await weiterleiten(zustand.ziel, { anfrage, roh, antwort });
    });
  });
  t.after(() => vorschaltung.close());
  return { url: vorschaltung.url, zustand, ereignisse };
}

test("Hermes auf Postgres mit aenderungen: kommt die EL-Wahl nicht, bricht schliessen() die wartende EL-Wahl beim Ende des Tests sofort ab", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  const anrufe = neueAnrufe();
  const vorschaltung = await vorschaltungOhneElWahl(t);
  const gesehen = {};
  const env = { TELNYX_API_BASE: vorschaltung.url };
  await mitHermesAufPostgres(t, { env, aenderungen: true }, async ({ srv, anbieter, warteBis: warteAufHermes }) => {
    gesehen.anbieter = anbieter;
    vorschaltung.zustand.ziel = anbieter.url;
    assert.equal((await anrufe.rufeAn(srv)).status, HTTP_OK);
    await warteAufHermes(t, () => vorschaltung.zustand.elWahlAbgelehnt, [vorschaltung.ereignisse]);
  });
  assert.equal(
    t.signal.aborted,
    false,
    "der Helfer kehrt zurueck, bevor die Zeitgrenze des Tests ablaeuft; die EL-Wahl endet also durch schliessen()",
  );
  assert.equal(
    gesehen.anbieter.schliessenVorWarteFrist(),
    true,
    `schliessen() der Attrappe endet vor ihrer Wartefrist von ${WARTE_FRIST_MS} ms, weil es die wartende EL-Wahl abbricht`,
  );
  const fehler = gesehen.anbieter.fehler();
  assert.ok(
    fehler.some((meldung) => meldung.includes(ABBRUCH_DER_EL_WAHL)),
    `schliessen() bricht die wartende EL-Wahl ab, statt ihre Frist abzuwarten; der Abbruch steht in fehler(): ${JSON.stringify(fehler)}`,
  );
});
