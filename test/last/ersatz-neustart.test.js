import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import test from "node:test";

import { adminAdresse, postgresAenderungen, postgresVorhanden, starteHermesAufEchtemPostgres } from "../anrufe/hermes-mit-postgres.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { mitVerbindung } from "../gemeinsam/postgres-datenbank.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";
import { EL_INBOUND_ACCESS_BOOT_ENV } from "../helpers.js";
import { warteBis } from "../pg-helpers.js";
import { starteDurchleitung, starteErsatz, ZUGANGS_KOPF } from "./ersatz-starten.js";
import { bezahleUeberStripe, ersatzUmgebung, hermesUmgebung, HTTP_OK, KURZE_GESPRAECHE, meldeBeiHermesAn, meldeMcpClientAn, rufeAnBisErgebnis, SPRACHE, warteAufErgebnis, warteAufNummer, werkzeug } from "./kundenweg-gegen-ersatz.js";

const ZEITGRENZE_MS = 240_000;
const BESTANDSKUNDE = "k6-bestand-0@last.invalid";
const ANRUFER_VORHER = "+4915112340701";
const ANRUFER_NACHHER = "+4915112340702";
const FERTIG_SQL = "SELECT id FROM call WHERE to_e164 = $1 AND status = 'completed' AND summary IS NOT NULL";
const ABGELEHNT = new Set([401, 403]);

async function lasseAnrufen(ersatz, von, nummer) {
  const antwort = await ersatz.hole("/ersatz/eingehend", { method: "POST", headers: { "content-type": "application/json", ...ZUGANGS_KOPF }, body: JSON.stringify({ from: von, to: nummer }) });
  const text = await antwort.text();
  assert.equal(antwort.status, HTTP_OK, `der Ersatz nimmt den eingehenden Anruf auf ${nummer} an: ${text}`);
}

const fertigeEingehende = async (mcp) => {
  const { daten } = await werkzeug(mcp, "list_calls", { language: SPRACHE });
  return (daten?.calls ?? []).filter(({ direction, status }) => direction === "inbound" && status === "completed");
};

const VERBINDUNG = Object.freeze({ TELNYX_SIP_TRUNK_CONNECTION_ID: "verbindung_neustart" });

for (const { name, hermesNeu, weg } of [
  { name: "Startet nur der Ersatz-Server neu", hermesNeu: false },
  { name: "Starten Ersatz-Server und Hermes auf derselben Datenbank neu", hermesNeu: true },
  { name: "Starten Ersatz-Server und Hermes auf derselben Datenbank neu und wählt ElevenLabs die Anrufe", hermesNeu: true, weg: { OUTBOUND_WEG: "elevenlabs" } },
]) {
  test(`${name}, führt ein vorher angelegter Kunde mit seiner alten Nummer einen ausgehenden und einen eingehenden Anruf bis zum Ergebnis`, { timeout: ZEITGRENZE_MS }, async (t) => {
    if (!postgresVorhanden()) return t.skip("kein Postgres");
    const durchleitung = await starteDurchleitung(t);
    const schluessel = generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "der" }).toString("base64");
    const umgebung = { ...ersatzUmgebung(durchleitung.url), ...VERBINDUNG, ERSATZ_TELNYX_SCHLUESSEL: schluessel };
    const ersatzVorher = await starteErsatz(t, umgebung, KURZE_GESPRAECHE);
    const telnyxSchluessel = (await (await ersatzVorher.hole("/ersatz/telnyx-schluessel")).text()).trim();
    const db = await echteDatenbankMitRolle(t);
    const { ELEVENLABS_INBOUND_SIP_USER, ELEVENLABS_INBOUND_SIP_PASSWORD } = EL_INBOUND_ACCESS_BOOT_ENV;
    const hermesWerte = { ...hermesUmgebung(ersatzVorher, telnyxSchluessel), ELEVENLABS_INBOUND_SIP_USER, ELEVENLABS_INBOUND_SIP_PASSWORD, ...VERBINDUNG, ...weg };
    let srv = await starteHermesAufEchtemPostgres(db.adresse, hermesWerte);
    try {
      const aenderungen = await postgresAenderungen(t, db.adresse);
      const quellen = () => ({ quellen: [aenderungen, durchleitung.quelle], kind: srv.child, ausgabe: () => srv.stdout });
      const hermes = (pfad, optionen = {}) => abrufMitFrist(`${srv.localUrl}${pfad}`, { redirect: "manual", ...optionen });
      durchleitung.zeigeAuf(srv.localUrl);

      const sitzungVorher = await meldeBeiHermesAn(hermes, ersatzVorher, BESTANDSKUNDE);
      await bezahleUeberStripe(hermes, ersatzVorher, sitzungVorher);
      const { number: nummer } = (await warteAufNummer(t, quellen(), { hermes, sitzung: sitzungVorher })).agent;
      await lasseAnrufen(ersatzVorher, ANRUFER_VORHER, nummer);
      await warteBis(t, quellen(), async () => {
        const { rows } = await mitVerbindung(adminAdresse(db.adresse), (verbindung) => verbindung.query(FERTIG_SQL, [nummer]));
        return rows.length > 0;
      });

      await ersatzVorher.stoppe();
      if (hermesNeu) await srv.stop();
      const ersatz = await starteErsatz(t, { ...umgebung, PORT: String(ersatzVorher.port) }, KURZE_GESPRAECHE);
      if (hermesNeu) {
        srv = await starteHermesAufEchtemPostgres(db.adresse, hermesWerte);
        durchleitung.zeigeAuf(srv.localUrl);
      }

      const sitzung = await meldeBeiHermesAn(hermes, ersatz, BESTANDSKUNDE);
      const stand = await warteAufNummer(t, quellen(), { hermes, sitzung });
      assert.equal(stand.agent.number, nummer, "der Kunde hat nach dem Neustart dieselbe Nummer");

      const mcp = { srv, token: await meldeMcpClientAn(ersatz, BESTANDSKUNDE) };
      const fruehere = new Set((await fertigeEingehende(mcp)).map(({ id }) => id));
      assert.equal(fruehere.size, 1, "der Anruf von vor dem Neustart steht noch in der Anrufliste des Kunden");
      await rufeAnBisErgebnis(t, quellen(), mcp);
      await lasseAnrufen(ersatz, ANRUFER_NACHHER, nummer);
      const neuer = await warteBis(t, quellen(), async () => (await fertigeEingehende(mcp)).find(({ id }) => !fruehere.has(id)));
      await warteAufErgebnis(t, quellen(), { mcp, callId: neuer.id });

      assert.deepEqual(durchleitung.meldungen().filter(({ status }) => ABGELEHNT.has(status)), [], "Hermes lehnt keine Meldung des Ersatzes ab");
      assert.deepEqual((await ersatz.status()).unbekanntePfade, [], "Hermes ruft nach dem Neustart nichts auf, was der Ersatz nicht kennt");
    } finally {
      await srv.stop();
    }
  });
}
