import assert from "node:assert/strict";
import { once } from "node:events";
import net from "node:net";
import test from "node:test";
import pg from "pg";

import { ANRUF_SPERRE_NAMENSRAUM } from "../../src/begriffe/speicher.ts";
import { starteAnrufstartAttrappe } from "../anrufe/elevenlabs-anrufstart-attrappe.js";
import { LOCALES } from "../../src/i18n/locales.ts";
import { mandantenAbruf, postgresVorhanden, seedeMandant, starteAnAnbieter } from "../anrufe/hermes-mit-postgres.js";
import { warteBis } from "../pg-helpers.js";
import { abrufMitFrist } from "./antwortfrist.mjs";
import { POSTGRES_VARIABLE } from "./echtes-postgres.js";
import { sperrAenderungen } from "./sperr-aenderungen.js";
import { echteDatenbankMitRolle } from "./test-rolle.js";

const ZEITGRENZE_MS = 240_000;
const HTTP_OK = 200;
const HTTP_UNAVAILABLE = 503;
const ZIEL = "+4930000000002";
const NICHT_GEWAEHLT = "call_not_created";
const KUNDE = Object.freeze({ id: "tenant_bestaetigen", sub: "sub-bestaetigen", e164: "+4930555000301" });
const ANRUFER = "+4915112340000";
const ANRUFE_SQL = "SELECT id, status FROM call WHERE to_e164 = $1 ORDER BY seq";
const ABO_AKTIV_SQL = "UPDATE tenant SET abo_zustand = 'aktiv' WHERE id = $1";
const BEENDEN_SQL = "UPDATE call SET status = 'completed' WHERE to_e164 = $1";
const ZURUECKSETZEN_SPERREN_SQL = `CREATE FUNCTION zuruecksetzen_sperren() RETURNS trigger LANGUAGE plpgsql AS $$
  BEGIN RAISE EXCEPTION 'zuruecksetzen gesperrt'; END $$;
  CREATE TRIGGER zuruecksetzen_sperren BEFORE UPDATE ON call FOR EACH ROW
  WHEN (OLD.status = 'active' AND NEW.status = 'failed') EXECUTE FUNCTION zuruecksetzen_sperren()`;
const SPERRE_WARTET_SQL = `SELECT count(*)::int AS anzahl FROM pg_locks WHERE locktype = 'advisory' AND NOT granted
  AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`;
const SPERRE = [ANRUF_SPERRE_NAMENSRAUM, KUNDE.id];
const PLAETZE_SQL = "SELECT call_id FROM leitungsplatz WHERE tenant_id = $1";
const ANLEGEN_SPERREN_SQL = `CREATE FUNCTION anlegen_sperren() RETURNS trigger LANGUAGE plpgsql AS $$
  BEGIN RAISE EXCEPTION 'anlegen gesperrt'; END $$;
  CREATE TRIGGER anlegen_sperren BEFORE INSERT ON call FOR EACH ROW EXECUTE FUNCTION anlegen_sperren()`;
const ANLEGEN_FREIGEBEN_SQL = "DROP TRIGGER anlegen_sperren ON call";
const ANLEGEN_FEHLER = "[place_call] Anlegen fehlgeschlagen";
const ZURUECKNEHMEN_FEHLER = "[pg] Anruf nach gescheitertem Anlegen nicht auf failed gesetzt:";

const RELAIS_HOST = "127.0.0.1";
const BELIEBIGER_PORT = 0;
const ANFRAGE_KOPF_BYTES = 5;
const EINFACHE_ANFRAGE = 0x51;
const ANLEGEN = "INSERT INTO call\n";
const ZAEHLUNG = "FROM call\n  WHERE tenant_id = $1 AND direction = 'outbound'";
const ZAEHLUNG_KAPUTT = "FROM cal_\n  WHERE tenant_id = $1 AND direction = 'outbound'";

const istCommit = (stueck) =>
  stueck[0] === EINFACHE_ANFRAGE && stueck.toString("latin1", ANFRAGE_KOPF_BYTES).startsWith("COMMIT");

function zaehlungBrechen(stueck) {
  const stelle = stueck.indexOf(ZAEHLUNG);
  if (stelle >= 0) stueck.write(ZAEHLUNG_KAPUTT, stelle, "latin1");
  return stueck;
}

async function starteAnlegenRelais(datenbankAdresse) {
  const ziel = new URL(datenbankAdresse);
  const zustand = { bestaetigungBrechen: null, zaehlungBrechen: false };
  const verbindungen = new Set();

  function oeffne(kunde) {
    const verbindung = { kunde, ziel: net.connect({ host: ziel.hostname, port: Number(ziel.port) }) };
    verbindungen.add(verbindung);
    const schliessen = () => {
      kunde.destroy();
      verbindung.ziel.destroy();
      verbindungen.delete(verbindung);
    };
    kunde.on("data", (stueck) => {
      if (zustand.bestaetigungBrechen && stueck.includes(ANLEGEN)) verbindung.angelegt = true;
      if (verbindung.angelegt && istCommit(stueck)) verbindung.brechen = zustand.bestaetigungBrechen;
      verbindung.ziel.write(zustand.zaehlungBrechen ? zaehlungBrechen(stueck) : stueck);
    });
    verbindung.ziel.on("data", async (stueck) => {
      if (!verbindung.brechen) return void kunde.write(stueck);
      const danach = verbindung.brechen;
      verbindung.brechen = null;
      await danach();
      return schliessen();
    });
    kunde.on("error", schliessen).on("close", schliessen);
    verbindung.ziel.on("error", schliessen).on("close", schliessen);
  }

  const server = net.createServer(oeffne);
  server.listen(BELIEBIGER_PORT, RELAIS_HOST);
  await once(server, "listening");
  const adresse = new URL(datenbankAdresse);
  adresse.hostname = RELAIS_HOST;
  adresse.port = String(server.address().port);
  return {
    adresse: adresse.href,
    brichtBestaetigung: (danach = async () => {}) => (zustand.bestaetigungBrechen = danach),
    brichtZaehlung: (an) => (zustand.zaehlungBrechen = an),
    normal: () => Object.assign(zustand, { bestaetigungBrechen: null, zaehlungBrechen: false }),
    async schliessen() {
      for (const { kunde, ziel: zielSocket } of verbindungen) {
        kunde.destroy();
        zielSocket.destroy();
      }
      server.close();
      await once(server, "close");
    },
  };
}

function verwaltungsAdresse(rollenAdresse) {
  const url = new URL(process.env[POSTGRES_VARIABLE]);
  url.pathname = new URL(rollenAdresse).pathname;
  return url.href;
}

async function mitKundeHinterRelais(t, lauf) {
  const db = await echteDatenbankMitRolle(t);
  const relais = await starteAnlegenRelais(db.adresse);
  const verwaltung = new pg.Client({ connectionString: verwaltungsAdresse(db.adresse) });
  await verwaltung.connect();
  const anbieter = await starteAnrufstartAttrappe({ t });
  const env = { ELEVENLABS_INBOUND_TENANT_IDS: KUNDE.id };
  const sql = (text, parameter) => verwaltung.query(text, parameter);
  let srv = await starteAnAnbieter({ adresse: relais.adresse, t }, anbieter, env);
  try {
    await srv.stop();
    await seedeMandant(sql, KUNDE);
    const sperren = await sperrAenderungen(t, db.adresse);
    srv = await starteAnAnbieter({ adresse: relais.adresse, t }, anbieter, env);
    return await lauf({ srv, kunde: mandantenAbruf(srv, KUNDE.sub), anbieter, relais, sql, sperren });
  } finally {
    await srv.stop();
    await relais.schliessen();
    await anbieter.schliessen();
    await verwaltung.end();
  }
}

const antwort = async (aufruf) => {
  const res = await aufruf;
  return { status: res.status, body: await res.json() };
};

const anrufe = async (sql) => (await sql(ANRUFE_SQL, [ZIEL])).rows;
const plaetze = async (sql) => (await sql(PLAETZE_SQL, [KUNDE.id])).rows;

async function rufeKundenAn(srv, sid) {
  const res = await abrufMitFrist(`${srv.localUrl}/voice/incoming`, {
    method: "POST",
    body: new URLSearchParams({ CallSid: sid, From: ANRUFER, To: KUNDE.e164 }),
  });
  return { status: res.status, xml: await res.text() };
}

async function scheitertNichtGewaehlt(kunde) {
  const erste = await antwort(kunde.rufeAn(ZIEL));
  assert.deepEqual([erste.status, erste.body.error], [HTTP_UNAVAILABLE, NICHT_GEWAEHLT]);
}

test(
  "Bestaetigen scheitert nach geschriebener Zeile: 503 ohne Wahl, die Zeile steht auf failed und der naechste Anruf zur selben Nummer wird neu angelegt und genau einmal gewaehlt",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    if (!postgresVorhanden()) return;
    await mitKundeHinterRelais(t, async ({ kunde, anbieter, relais, sql }) => {
      relais.brichtBestaetigung();
      await scheitertNichtGewaehlt(kunde);
      assert.deepEqual(await plaetze(sql), [], "nach dem gescheiterten Anlegen ist kein Leitungsplatz belegt");
      relais.normal();
      const [gescheitert] = await anrufe(sql);
      assert.equal(gescheitert.status, "failed");
      const zweite = await antwort(kunde.rufeAn(ZIEL));
      assert.equal(zweite.status, HTTP_OK);
      assert.equal(zweite.body.deduplicated, false);
      assert.notEqual(zweite.body.callId, gescheitert.id);
      assert.deepEqual(await anrufe(sql), [
        { id: gescheitert.id, status: "failed" },
        { id: zweite.body.callId, status: "active" },
      ]);
      assert.equal(anbieter.starts().length, 1);
    });
  },
);

test(
  "Bestaetigen scheitert, die Zeile ist inzwischen anderswo beendet: ihr Status bleibt unveraendert",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    if (!postgresVorhanden()) return;
    await mitKundeHinterRelais(t, async ({ kunde, anbieter, relais, sql }) => {
      relais.brichtBestaetigung(() => sql(BEENDEN_SQL, [ZIEL]));
      await scheitertNichtGewaehlt(kunde);
      relais.normal();
      assert.deepEqual((await anrufe(sql)).map((zeile) => zeile.status), ["completed"]);
      assert.equal(anbieter.starts().length, 0);
    });
  },
);

test(
  "Bestaetigen scheitert und das Zuruecksetzen auf failed scheitert auch: 503 ohne Wahl, der Fehler steht im Protokoll",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    if (!postgresVorhanden()) return;
    await mitKundeHinterRelais(t, async ({ srv, kunde, anbieter, relais, sql }) => {
      await sql(ZURUECKSETZEN_SPERREN_SQL);
      relais.brichtBestaetigung();
      await scheitertNichtGewaehlt(kunde);
      relais.normal();
      assert.deepEqual((await anrufe(sql)).map((zeile) => zeile.status), ["active"]);
      assert.equal(anbieter.starts().length, 0);
      assert.ok(srv.stdout.includes(`${ZURUECKNEHMEN_FEHLER} zuruecksetzen gesperrt`), srv.stdout);
    });
  },
);

test(
  "Zaehlung fuer das Stundenlimit scheitert unter der Sperre: 503 ohne Zeile und ohne Wahl, der naechste Anruf laeuft sofort",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    if (!postgresVorhanden()) return;
    await mitKundeHinterRelais(t, async ({ kunde, anbieter, relais, sql, sperren }) => {
      await sql("SELECT pg_advisory_lock($1, hashtext($2))", SPERRE);
      const erste = antwort(kunde.rufeAn(ZIEL));
      try {
        await warteBis(t, { quellen: [sperren] }, async () => {
          await sperren.lesen();
          const { rows } = await sql(SPERRE_WARTET_SQL);
          return rows[0].anzahl >= 1;
        });
        relais.brichtZaehlung(true);
      } finally {
        await sql("SELECT pg_advisory_unlock($1, hashtext($2))", SPERRE);
      }
      assert.deepEqual([(await erste).status, (await erste).body.error], [HTTP_UNAVAILABLE, NICHT_GEWAEHLT]);
      relais.normal();
      assert.deepEqual(await anrufe(sql), []);
      assert.deepEqual(await plaetze(sql), [], "nach der gescheiterten Zaehlung ist kein Leitungsplatz belegt");
      assert.equal(anbieter.starts().length, 0);
      const zweite = await antwort(kunde.rufeAn(ZIEL));
      assert.equal(zweite.status, HTTP_OK);
      assert.equal(zweite.body.deduplicated, false);
      assert.deepEqual(await anrufe(sql), [{ id: zweite.body.callId, status: "active" }]);
      assert.equal(anbieter.starts().length, 1);
    });
  },
);

test(
  "Schreiben der call-Zeile scheitert: 503 ohne Zeile, ohne Leitungsplatz und ohne Wahl, der naechste Anruf laeuft sofort",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    if (!postgresVorhanden()) return;
    await mitKundeHinterRelais(t, async ({ srv, kunde, anbieter, sql }) => {
      await sql(ANLEGEN_SPERREN_SQL);
      await scheitertNichtGewaehlt(kunde);
      assert.deepEqual(await plaetze(sql), [], "kein Leitungsplatz ohne Anruf");
      assert.deepEqual(await anrufe(sql), []);
      assert.equal(anbieter.starts().length, 0);
      assert.ok(srv.stdout.includes(ANLEGEN_FEHLER), srv.stdout);
      await sql(ANLEGEN_FREIGEBEN_SQL);
      const zweite = await antwort(kunde.rufeAn(ZIEL));
      assert.equal(zweite.status, HTTP_OK);
      assert.equal(zweite.body.deduplicated, false);
      assert.deepEqual(await anrufe(sql), [{ id: zweite.body.callId, status: "active" }]);
      assert.deepEqual([...new Set((await plaetze(sql)).map((zeile) => zeile.call_id))], [zweite.body.callId]);
      assert.equal(anbieter.starts().length, 1);
    });
  },
);

test(
  "Bestaetigen scheitert bei einem eingehenden Anruf: der Anrufer hoert die technische Ansage, der Anruf steht auf failed und belegt keinen Leitungsplatz, der naechste wird angenommen",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    if (!postgresVorhanden()) return;
    await mitKundeHinterRelais(t, async ({ srv, relais, sql }) => {
      await sql(ABO_AKTIV_SQL, [KUNDE.id]);
      relais.brichtBestaetigung();
      const erste = await rufeKundenAn(srv, "CAbestaetigen1");
      relais.normal();
      assert.equal(erste.status, HTTP_OK);
      assert.ok(erste.xml.includes(LOCALES.en.turnErrorSpeech), erste.xml);
      assert.doesNotMatch(erste.xml, /<Dial/);
      const zeilen = (await sql(ANRUFE_SQL, [KUNDE.e164])).rows;
      assert.deepEqual(zeilen.map((zeile) => zeile.status), ["failed"]);
      assert.deepEqual(await plaetze(sql), []);
      const zweite = await rufeKundenAn(srv, "CAbestaetigen2");
      assert.match(zweite.xml, /<Dial/);
    });
  },
);
