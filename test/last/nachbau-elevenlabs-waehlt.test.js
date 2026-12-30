import assert from "node:assert/strict";
import test from "node:test";

import { ersatzEinstellungen, hermesEinstellungen } from "../../scripts/last/nachbau-einstellungen.mjs";
import { postgresAenderungen, postgresVorhanden, starteHermesAufEchtemPostgres } from "../anrufe/hermes-mit-postgres.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { leseAnfragen } from "../gemeinsam/nachbau.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";
import { BASE_ENV } from "../helpers.js";
import { gespraechsabrufe, wartendAufMeldung } from "./ersatz-gespraech-gemeldet.js";
import { starteDurchleitung, starteErsatz } from "./ersatz-starten.js";
import { bezahleUeberStripe, KURZE_GESPRAECHE, meldeBeiHermesAn, meldeMcpClientAn, rufeAnBisErgebnis, SPRACHE, warteAufNummer, werkzeug } from "./kundenweg-gegen-ersatz.js";

const ZEITGRENZE = Object.freeze({ timeout: 240_000 });
const KUNDEN_MAIL = "kundin.nachbau-waehlt@last.invalid";
const VOM_TESTSERVER = new Set(["PORT", "DATABASE_URL"]);

function hermesWieImNachbau({ ersatz, telnyxSchluessel }) {
  const werte = hermesEinstellungen({ hermes: BASE_ENV.PUBLIC_URL, ersatz: ersatz.url, telnyxSchluessel });
  return Object.fromEntries(Object.entries(werte).filter(([name, wert]) => wert !== undefined && !VOM_TESTSERVER.has(name)));
}

async function anfragenAn(ersatz) {
  const anfragen = await leseAnfragen(ersatz);
  const anzahl = (gesucht) => anfragen.filter(({ methode, pfad }) => methode === "POST" && pfad === gesucht).length;
  return { ueberElevenLabs: anzahl("/v1/convai/sip-trunk/outbound-call"), ueberTelnyx: anzahl("/v2/calls"), gespraechsabrufe: await gespraechsabrufe(ersatz) };
}

test("Im Nachbau des Lasttests wählt ElevenLabs: Der Anruf eines neuen Kunden endet completed, sein Ergebnis entsteht aus dem gemeldeten Gespräch ohne Abruf, und Hermes wählt nie selbst über Telnyx", ZEITGRENZE, async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  const durchleitung = await starteDurchleitung(t);
  const ersatz = await starteErsatz(t, ersatzEinstellungen({ hermes: durchleitung.url }), { ...KURZE_GESPRAECHE, mitschrift: "an" });
  const telnyxSchluessel = (await (await ersatz.hole("/ersatz/telnyx-schluessel")).text()).trim();
  const db = await echteDatenbankMitRolle(t);
  const srv = await starteHermesAufEchtemPostgres(db.adresse, hermesWieImNachbau({ ersatz, telnyxSchluessel }));
  t.after(() => srv.stop());
  durchleitung.zeigeAuf(srv.localUrl);
  const quellen = { quellen: [await postgresAenderungen(t, db.adresse), durchleitung.quelle], kind: srv.child, ausgabe: () => srv.stdout };
  const hermes = (pfad, optionen = {}) => abrufMitFrist(`${srv.localUrl}${pfad}`, { redirect: "manual", ...optionen });
  const sitzung = await meldeBeiHermesAn(hermes, ersatz, KUNDEN_MAIL);
  await bezahleUeberStripe(hermes, ersatz, sitzung);
  await warteAufNummer(t, quellen, { hermes, sitzung });
  const mcp = { srv, token: await meldeMcpClientAn(ersatz, KUNDEN_MAIL) };
  await srv.hintergrund.anhalten();

  const { callId } = await wartendAufMeldung(t, durchleitung, () => rufeAnBisErgebnis(t, quellen, mcp));

  const { daten } = await werkzeug(mcp, "list_calls", { language: SPRACHE });
  assert.equal(daten.calls.find(({ id }) => id === callId).status, "completed");
  assert.deepEqual(await anfragenAn(ersatz), { ueberElevenLabs: 1, ueberTelnyx: 0, gespraechsabrufe: 0 });
  assert.deepEqual((await ersatz.status()).unbekanntePfade, [], "Hermes ruft nichts auf, was der Ersatz-Server nicht kennt");
});
