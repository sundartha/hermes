import assert from "node:assert/strict";
import test from "node:test";

import { adminAdresse, postgresAenderungen, postgresVorhanden, starteHermesAufEchtemPostgres } from "../anrufe/hermes-mit-postgres.js";
import { umleitungVonBrevo } from "../anrufe/mail-attrappe.js";
import { MINUTENTAKT_AUF_SIGNAL, starteMinutenlauf } from "../anrufe/transkript-lauf-hilfen.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { mitVerbindung } from "../gemeinsam/postgres-datenbank.js";
import { ERSATZ_ZUGANG_TESTWERT } from "../gemeinsam/erfundene-geheimnisse.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";
import { warteBis } from "../pg-helpers.js";
import { antworteMit, starteDurchleitung, starteEmpfaenger, starteErsatz } from "./ersatz-starten.js";
import { bezahleUeberStripe, ersatzUmgebung, hermesUmgebung, meldeBeiHermesAn } from "./kundenweg-gegen-ersatz.js";

const ZEITGRENZE_MS = 180_000;
const HTTP_FEHLER = 500;
const KUNDIN = "kundin.kundenmail@last.invalid";
const VERSAND = Object.freeze({ methode: "POST", pfad: "/v3/smtp/email" });
const ANLAESSE = ["vertrag", "willkommen"];
const FREIGEGEBEN_SQL = "SELECT anlass, empfaenger, versendet_at IS NOT NULL AS versendet, anbieter_kennung FROM kundenmail WHERE freigegeben_at IS NOT NULL ORDER BY anlass";

test("ERSATZ-KUNDENMAIL-1: schließt ein Kunde ein Abo ab, nimmt der Ersatz-Server seine Willkommens- und seine Vertragsmail an, und beim echten Mailanbieter kommt nichts an", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  const echterAnbieter = await starteEmpfaenger(t, (_meldung, antwort) => antworteMit(antwort, HTTP_FEHLER));
  const durchleitung = await starteDurchleitung(t);
  const ersatz = await starteErsatz(t, ersatzUmgebung(durchleitung.url));
  const telnyxSchluessel = (await (await ersatz.hole("/ersatz/telnyx-schluessel")).text()).trim();
  const db = await echteDatenbankMitRolle(t);
  const srv = await starteHermesAufEchtemPostgres(db.adresse, {
    ...hermesUmgebung(ersatz, telnyxSchluessel),
    BREVO_API_BASE: ersatz.url,
    BREVO_API_KEY: ERSATZ_ZUGANG_TESTWERT,
    MAIL_FROM: "hermes@last.invalid",
    NODE_OPTIONS: `${MINUTENTAKT_AUF_SIGNAL.NODE_OPTIONS} ${umleitungVonBrevo(echterAnbieter.url)}`,
  });
  try {
    const quellen = { quellen: [await postgresAenderungen(t, db.adresse), echterAnbieter.quelle], kind: srv.child, ausgabe: () => srv.stdout };
    durchleitung.zeigeAuf(srv.localUrl);
    const hermes = (pfad, optionen = {}) => abrufMitFrist(`${srv.localUrl}${pfad}`, { redirect: "manual", ...optionen });
    const mails = () => mitVerbindung(adminAdresse(db.adresse), async (verbindung) => (await verbindung.query(FREIGEGEBEN_SQL)).rows);

    await bezahleUeberStripe(hermes, ersatz, await meldeBeiHermesAn(hermes, ersatz, KUNDIN));
    await warteBis(t, quellen, async () => (await mails()).length === ANLAESSE.length);
    starteMinutenlauf(srv);
    const verschickt = await warteBis(t, quellen, async () => {
      if (echterAnbieter.meldungen().some(({ pfad }) => pfad === VERSAND.pfad)) return [];
      const stand = await mails();
      return stand.every(({ versendet }) => versendet) ? stand : null;
    });

    assert.deepEqual(echterAnbieter.meldungen().map(({ methode, pfad }) => ({ methode, pfad })), [], "keine Anfrage geht an https://api.brevo.com");
    assert.deepEqual(verschickt.map(({ anlass, empfaenger }) => ({ anlass, empfaenger })), ANLAESSE.map((anlass) => ({ anlass, empfaenger: KUNDIN })), "beide Mails gehen an die Kundin");
    const kennungen = verschickt.map(({ anbieter_kennung: kennung }) => kennung);
    assert.ok(kennungen.every(Boolean), `der Ersatz-Server nennt zu jeder Mail eine Kennung wie der echte Anbieter: ${JSON.stringify(kennungen)}`);
    assert.equal(new Set(kennungen).size, ANLAESSE.length, `jede Mail hat ihre eigene Kennung: ${JSON.stringify(kennungen)}`);
    assert.deepEqual((await ersatz.status()).unbekanntePfade, [], "der Ersatz-Server kennt jeden Weg, den Hermes dabei aufruft");
  } finally {
    await srv.stop();
  }
});
