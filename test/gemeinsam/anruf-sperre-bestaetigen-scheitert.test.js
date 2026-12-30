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
import { HALT_MELDUNG } from "./antwort-halt.js";
import { abrufMitFrist } from "./antwortfrist.mjs";
import { halteDatenbankAn, stoereDatenbank } from "./datenbank-stoerung.js";
import { POSTGRES_VARIABLE } from "./postgres-datenbank.js";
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
const ANLEGEN = Object.freeze({ tabelle: "call", bei: "INSERT" });
const AUF_FAILED_SETZEN = Object.freeze({ tabelle: "call", bei: "UPDATE", wenn: "OLD.status = 'active' AND NEW.status = 'failed'" });
const ANDERES_ZIEL = "+4930000000003";
const BEENDETER_ANRUF = "call_schon_beendet";
const BEENDETER_ANRUF_SQL = `INSERT INTO call (id, tenant_id, stream_token, direction, to_e164, status, started_at, ended_at)
  SELECT '${BEENDETER_ANRUF}', $1, 'tok_schon_beendet', 'outbound', $2, 'completed', jetzt, jetzt FROM to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS jetzt`;
const NUR_DIE_ZAEHLUNG = Object.freeze({ tabelle: "call", bei: "lesen", wenn: `gelesen.id = '${BEENDETER_ANRUF}'` });
const SPERRE_WARTET_SQL = `SELECT count(*)::int AS anzahl FROM pg_locks WHERE locktype = 'advisory' AND NOT granted
  AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`;
const SPERRE = [ANRUF_SPERRE_NAMENSRAUM, KUNDE.id];
const PLAETZE_SQL = "SELECT call_id FROM leitungsplatz WHERE tenant_id = $1";
const ANLEGEN_FEHLER = "[place_call] Anlegen fehlgeschlagen";
const ZURUECKNEHMEN_FEHLER = "[pg] Anruf nach gescheitertem Anlegen nicht auf failed gesetzt:";

const RELAIS_HOST = "127.0.0.1";
const BELIEBIGER_PORT = 0;
const COMMIT_BESTAETIGT = "COMMIT\0";

async function starteAnlegenRelais(datenbankAdresse) {
  const ziel = new URL(datenbankAdresse);
  const zustand = { getrennt: 0, vorDemTrennen: async () => undefined };
  const verbindungen = new Set();

  function oeffne(kunde) {
    const verbindung = { kunde, ziel: net.connect({ host: ziel.hostname, port: Number(ziel.port) }), angelegt: false, bestaetigungVerloren: false };
    verbindungen.add(verbindung);
    const schliessen = () => {
      kunde.destroy();
      verbindung.ziel.destroy();
      verbindungen.delete(verbindung);
    };
    kunde.on("data", (stueck) => verbindung.ziel.write(stueck));
    verbindung.ziel.on("data", async (stueck) => {
      if (verbindung.bestaetigungVerloren) return;
      if (stueck.includes(HALT_MELDUNG)) verbindung.angelegt = true;
      if (!verbindung.angelegt || !stueck.includes(COMMIT_BESTAETIGT)) {
        kunde.write(stueck);
        return;
      }
      verbindung.bestaetigungVerloren = true;
      zustand.getrennt += 1;
      await zustand.vorDemTrennen();
      schliessen();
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
    vorDemTrennen: (arbeit) => (zustand.vorDemTrennen = arbeit),
    halt: { anzahl: async () => zustand.getrennt, freigeben: async () => undefined },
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

const bestaetigungGehtVerloren = (t, { sql, relais }) => halteDatenbankAn(t, { sql, halt: relais.halt, warteBis }, ANLEGEN);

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
      const verlust = await bestaetigungGehtVerloren(t, { sql, relais });
      await scheitertNichtGewaehlt(kunde);
      assert.deepEqual(await plaetze(sql), [], "nach dem gescheiterten Anlegen ist kein Leitungsplatz belegt");
      await verlust.beheben();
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
      relais.vorDemTrennen(() => sql(BEENDEN_SQL, [ZIEL]));
      const verlust = await bestaetigungGehtVerloren(t, { sql, relais });
      await scheitertNichtGewaehlt(kunde);
      await verlust.beheben();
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
      const zuruecksetzen = await stoereDatenbank(t, sql, AUF_FAILED_SETZEN);
      const verlust = await bestaetigungGehtVerloren(t, { sql, relais });
      await scheitertNichtGewaehlt(kunde);
      await verlust.beheben();
      assert.deepEqual((await anrufe(sql)).map((zeile) => zeile.status), ["active"]);
      assert.equal(anbieter.starts().length, 0);
      assert.ok(srv.stdout.includes(`${ZURUECKNEHMEN_FEHLER} ${zuruecksetzen.meldung}`), srv.stdout);
      await zuruecksetzen.beheben();
    });
  },
);

test(
  "Zaehlung fuer das Stundenlimit scheitert unter der Sperre: 503 ohne Zeile und ohne Wahl, der naechste Anruf laeuft sofort",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    if (!postgresVorhanden()) return;
    await mitKundeHinterRelais(t, async ({ kunde, anbieter, sql, sperren }) => {
      await sql(BEENDETER_ANRUF_SQL, [KUNDE.id, ANDERES_ZIEL]);
      await sql("SELECT pg_advisory_lock($1, hashtext($2))", SPERRE);
      let zaehlung;
      const erste = antwort(kunde.rufeAn(ZIEL));
      try {
        await warteBis(t, { quellen: [sperren] }, async () => {
          await sperren.lesen();
          const { rows } = await sql(SPERRE_WARTET_SQL);
          return rows[0].anzahl >= 1;
        });
        zaehlung = await stoereDatenbank(t, sql, NUR_DIE_ZAEHLUNG);
      } finally {
        await sql("SELECT pg_advisory_unlock($1, hashtext($2))", SPERRE);
      }
      assert.deepEqual([(await erste).status, (await erste).body.error], [HTTP_UNAVAILABLE, NICHT_GEWAEHLT]);
      await zaehlung.beheben();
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
      const anlegen = await stoereDatenbank(t, sql, ANLEGEN);
      await scheitertNichtGewaehlt(kunde);
      assert.deepEqual(await plaetze(sql), [], "kein Leitungsplatz ohne Anruf");
      assert.deepEqual(await anrufe(sql), []);
      assert.equal(anbieter.starts().length, 0);
      assert.ok(srv.stdout.includes(`${ANLEGEN_FEHLER} tenant=${KUNDE.id}: ${anlegen.meldung}`), srv.stdout);
      await anlegen.beheben();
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
      const verlust = await bestaetigungGehtVerloren(t, { sql, relais });
      const erste = await rufeKundenAn(srv, "CAbestaetigen1");
      await verlust.beheben();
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
