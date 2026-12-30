import assert from "node:assert/strict";
import test from "node:test";

import { adminAdresse, postgresAenderungen, postgresVorhanden, starteHermesAufEchtemPostgres } from "../anrufe/hermes-mit-postgres.js";
import { MINUTENTAKT_AUF_SIGNAL, starteMinutenlauf } from "../anrufe/transkript-lauf-hilfen.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { mitVerbindung } from "../gemeinsam/postgres-datenbank.js";
import { ERSATZ_SIP_PASSWORT, ERSATZ_STRIPE_TESTGEHEIMNIS, ERSATZ_ZUGANG_TESTWERT } from "../gemeinsam/erfundene-geheimnisse.js";
import { echteDatenbankMitRolle } from "../gemeinsam/test-rolle.js";
import { signiere } from "../../scripts/ersatz/stripe.mjs";
import { warteBis } from "../pg-helpers.js";
import { starteDurchleitung, starteErsatz, ZUGANGS_KOPF } from "./ersatz-starten.js";
import {
  bezahleUeberStripe,
  ersatzUmgebung,
  hermesUmgebung,
  HTTP_OK,
  KURZE_GESPRAECHE,
  meldeBeiHermesAn,
  meldeMcpClientAn,
  rufeAnBisErgebnis,
  warteAufNummer,
  werkzeug,
  zustand,
} from "./kundenweg-gegen-ersatz.js";

const ZEITGRENZE = Object.freeze({ timeout: 120_000 });
const HTTP_ABGEMELDET = 401;
const MS_JE_SEKUNDE = 1000;
const ANRUFER = "+4915112340781";
const KUENDIGEN_PFAD = "/api/self-service/billing/subscription/cancel";
const ABO_PFAD = "/api/self-service/billing/subscription";
const LAGE_PFAD = "/api/self-service/billing/status";
const STRIPE_MELDUNG_PFAD = "/webhooks/stripe";
const EINGEHEND_PFAD = "/voice/incoming";
const ANRUF_ENDE_PFAD = "/voice/status";
const MAIL_BESTAETIGUNG = "Bestätigung deiner Kündigung";
const MAIL_ENDE = "Dein Abo ist beendet";
const OFFENE_MAILS_SQL = "SELECT 1 FROM kundenmail WHERE freigegeben_at IS NOT NULL AND versendet_at IS NULL";
const WEITERER_ANRUF = Object.freeze({ to: "+4915112340888", objective: "Einen Tisch reservieren.", opening_sentence: "ich möchte einen Tisch reservieren", language: "de" });

const JSON_KOPF = Object.freeze({ "content-type": "application/json" });
const alsJson = (koerper, kopf) => ({ method: "POST", headers: { ...JSON_KOPF, ...kopf }, body: JSON.stringify(koerper) });
const gesendetAn = (ziel) => ({ methode, pfad }) => methode === "POST" && pfad === ziel;
const deutschesDatum = (sekunden) => new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", day: "2-digit", month: "2-digit", year: "numeric" }).format(sekunden * MS_JE_SEKUNDE);

async function gelesen(antwort) {
  const text = await antwort.text();
  assert.equal(antwort.status, HTTP_OK, `erwartet 200, war ${antwort.status}: ${text}`);
  return JSON.parse(text);
}

async function starteWelt(t) {
  const durchleitung = await starteDurchleitung(t);
  const ersatz = await starteErsatz(t, ersatzUmgebung(durchleitung.url), { ...KURZE_GESPRAECHE, mitschrift: "an" });
  const telnyxSchluessel = (await (await ersatz.hole("/ersatz/telnyx-schluessel")).text()).trim();
  const db = await echteDatenbankMitRolle(t);
  const welt = { t, ersatz, durchleitung, aenderungen: null, srv: null };
  welt.starteHermes = async () => {
    welt.srv = await starteHermesAufEchtemPostgres(db.adresse, {
      ...hermesUmgebung(ersatz, telnyxSchluessel),
      BREVO_API_BASE: ersatz.url,
      BREVO_API_KEY: ERSATZ_ZUGANG_TESTWERT,
      MAIL_FROM: "hermes@last.invalid",
      ELEVENLABS_INBOUND_SIP_USER: "sip-kuendigung",
      ELEVENLABS_INBOUND_SIP_PASSWORD: ERSATZ_SIP_PASSWORT,
      ...MINUTENTAKT_AUF_SIGNAL,
    });
    durchleitung.zeigeAuf(welt.srv.localUrl);
  };
  welt.quellen = () => ({ quellen: [welt.aenderungen, durchleitung.quelle], kind: welt.srv.child, ausgabe: () => welt.srv.stdout });
  welt.hermes = (pfad, optionen = {}) => abrufMitFrist(`${welt.srv.localUrl}${pfad}`, { redirect: "manual", ...optionen });
  welt.anfragen = async (passt) => (await gelesen(await ersatz.hole("/ersatz/anfragen", { headers: ZUGANGS_KOPF }))).filter(passt);
  welt.offeneMails = () => mitVerbindung(adminAdresse(db.adresse), async (verbindung) => (await verbindung.query(OFFENE_MAILS_SQL)).rowCount);
  await welt.starteHermes();
  welt.aenderungen = await postgresAenderungen(t, db.adresse);
  return welt;
}

async function kundinMitNummer(welt, email) {
  const { t, hermes, ersatz } = welt;
  const sitzung = await meldeBeiHermesAn(hermes, ersatz, email);
  await bezahleUeberStripe(hermes, ersatz, sitzung);
  const { agent } = await warteAufNummer(t, welt.quellen(), { hermes, sitzung });
  const [{ id: abo }] = (await gelesen(await ersatz.hole("/v1/subscriptions", { headers: ZUGANGS_KOPF }))).data;
  return { email, sitzung, nummer: agent.number, abo, mcp: { srv: welt.srv, token: await meldeMcpClientAn(ersatz, email) } };
}

const kuendige = async ({ hermes, srv }, { sitzung }) => gelesen(await hermes(KUENDIGEN_PFAD, alsJson({}, { cookie: sitzung, origin: srv.localUrl })));
const lies = async ({ hermes }, pfad, sitzung) => gelesen(await hermes(pfad, { headers: { cookie: sitzung } }));
const aboBeiStripe = async ({ ersatz }, { abo }) => gelesen(await ersatz.hole(`/v1/subscriptions/${abo}`, { headers: ZUGANGS_KOPF }));

async function gesendeteMails(welt, betreff) {
  const anfragen = await welt.anfragen(gesendetAn("/v3/smtp/email"));
  const mails = anfragen.map(({ inhalt }) => JSON.parse(inhalt));
  return mails.filter(({ subject }) => subject === betreff);
}

async function mailMitBetreff(welt, betreff) {
  const { t, srv } = welt;
  await warteBis(t, welt.quellen(), async () => (await welt.offeneMails()) > 0 || (await gesendeteMails(welt, betreff)).length > 0);
  starteMinutenlauf(srv);
  await warteBis(t, welt.quellen(), async () => (await welt.offeneMails()) === 0);
  const treffer = await gesendeteMails(welt, betreff);
  assert.equal(treffer.length, 1, `genau eine Mail „${betreff}“`);
  return treffer[0];
}

async function periodeEndet(welt, kundin) {
  const [{ current_period_end: ende }] = (await aboBeiStripe(welt, kundin)).items.data;
  const beendet = await gelesen(await welt.ersatz.hole("/ersatz/stripe-monatswechsel", alsJson({ abo: kundin.abo, jetzt: ende }, ZUGANGS_KOPF)));
  return { ende, beendet };
}

async function stripeMeldetEnde({ hermes }, abo) {
  const roh = JSON.stringify({ id: "evt_kuendigung_ende", object: "event", type: "customer.subscription.deleted", created: abo.ended_at, data: { object: abo } });
  await gelesen(await hermes(STRIPE_MELDUNG_PFAD, { method: "POST", headers: { ...JSON_KOPF, "stripe-signature": signiere(ERSATZ_STRIPE_TESTGEHEIMNIS, roh) }, body: roh }));
}

async function ruftAn(welt, nummer) {
  const { t, ersatz, durchleitung } = welt;
  const beantwortet = (ziel) => durchleitung.meldungen().filter(({ pfad, status }) => pfad === ziel && status !== null);
  const vorher = { eingang: beantwortet(EINGEHEND_PFAD).length, ende: beantwortet(ANRUF_ENDE_PFAD).length };
  await gelesen(await ersatz.hole("/ersatz/eingehend", alsJson({ from: ANRUFER, to: nummer }, ZUGANGS_KOPF)));
  const { antwort } = await warteBis(t, welt.quellen(), () => beantwortet(EINGEHEND_PFAD)[vorher.eingang]);
  const agentHebtAb = antwort.includes("<Dial");
  if (agentHebtAb) await warteBis(t, welt.quellen(), () => beantwortet(ANRUF_ENDE_PFAD)[vorher.ende]);
  return { agentHebtAb };
}

const istNummernLoeschung = ({ methode, pfad }) => methode === "DELETE" && /^\/(v2\/phone_numbers|v1\/convai\/phone-numbers)\/[^/]+$/.test(pfad);
const nummerGeloescht = (welt) => welt.anfragen(istNummernLoeschung);
const warteAufFreigabe = (welt) => warteBis(welt.t, welt.quellen(), async () => {
  const wege = (await nummerGeloescht(welt)).map(({ pfad }) => pfad);
  return wege.some((pfad) => pfad.startsWith("/v2/")) && wege.some((pfad) => pfad.startsWith("/v1/"));
});

test("ERSATZ-KUENDIGUNG-1: kündigt eine Kundin, bleibt Hermes bis zum Ende des bezahlten Monats nutzbar und bucht nichts mehr ab, danach sind Abo, Nummer und Anrufe weg, und zu Kündigung und Ende kommt je eine Mail", ZEITGRENZE, async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  const welt = await starteWelt(t);
  try {
    const kundin = await kundinMitNummer(welt, "kundin.kuendigung@last.invalid");

    assert.deepEqual(await kuendige(welt, kundin), { status: "done" });
    const [{ current_period_end: ende }] = (await aboBeiStripe(welt, kundin)).items.data;
    const anStripe = await welt.anfragen(gesendetAn(`/v1/subscriptions/${kundin.abo}`));
    assert.deepEqual(anStripe.map(({ inhalt }) => inhalt), ["cancel_at_period_end=true"], "bei Stripe ist genau die Kündigung zum Periodenende eingetragen");
    const bestaetigung = await mailMitBetreff(welt, MAIL_BESTAETIGUNG);
    assert.deepEqual(bestaetigung.to, [{ email: kundin.email }]);
    assert.ok(bestaetigung.textContent.includes(`Endet am: ${deutschesDatum(ende)}`), `die Bestätigung nennt das Ende ${deutschesDatum(ende)}: ${bestaetigung.textContent}`);

    const gekuendigt = await lies(welt, ABO_PFAD, kundin.sitzung);
    assert.equal(gekuendigt.subscription.nextCharge, null, "der Kundenbereich kündigt keine weitere Abbuchung an");
    assert.equal((await zustand(welt.hermes, kundin.sitzung)).agent.number, kundin.nummer, "bis zum Ende behält die Kundin ihre Nummer");
    await rufeAnBisErgebnis(t, welt.quellen(), kundin.mcp);
    assert.deepEqual(await ruftAn(welt, kundin.nummer), { agentHebtAb: true }, "bis zum Ende nimmt der Agent Anrufe an");
    assert.deepEqual(await nummerGeloescht(welt), [], "vor dem Ende wird die Nummer nicht freigegeben");

    const { beendet } = await periodeEndet(welt, kundin);
    assert.equal(beendet.status, "canceled");
    await stripeMeldetEnde(welt, beendet);

    await warteAufFreigabe(welt);
    const schluss = await mailMitBetreff(welt, MAIL_ENDE);
    assert.deepEqual(schluss.to, [{ email: kundin.email }]);
    assert.ok(schluss.textContent.includes("nichts mehr abgebucht"), `die Mail zum Ende sagt, dass nichts mehr abgebucht wird: ${schluss.textContent}`);

    const alteSitzung = await welt.hermes(LAGE_PFAD, { headers: { cookie: kundin.sitzung } });
    assert.equal(alteSitzung.status, HTTP_ABGEMELDET, "die Kundin ist überall abgemeldet");
    const neueSitzung = await meldeBeiHermesAn(welt.hermes, welt.ersatz, kundin.email);
    assert.equal((await lies(welt, ABO_PFAD, neueSitzung)).subscription, null, "nach neuer Anmeldung zeigt der Kundenbereich kein Abo mehr");

    const gewaehltVorher = (await welt.anfragen(gesendetAn("/v2/calls"))).length;
    const anruf = await werkzeug(kundin.mcp, "place_call", WEITERER_ANRUF);
    assert.equal(anruf.fehler, true, `Hermes lehnt einen neuen Anruf ab: ${anruf.text}`);
    const nummerUeberMcp = await werkzeug(kundin.mcp, "get_agent_number", { language: "de" });
    assert.ok(!nummerUeberMcp.text.includes(kundin.nummer), `der Assistent nennt die alte Nummer nicht mehr: ${nummerUeberMcp.text}`);
    assert.deepEqual(await ruftAn(welt, kundin.nummer), { agentHebtAb: false }, "auf der alten Nummer hebt kein Agent mehr ab");
    assert.equal((await welt.anfragen(gesendetAn("/v2/calls"))).length, gewaehltVorher, "nach dem Ende wird nichts mehr gewählt");
    assert.equal((await welt.anfragen(gesendetAn(`/v1/subscriptions/${kundin.abo}`))).length, 1, "Hermes hat das Abo nach der Kündigung nicht mehr angefasst");
    assert.deepEqual((await welt.ersatz.status()).unbekanntePfade, [], "der Ersatz kennt jeden Weg, den Hermes dabei aufruft");
  } finally {
    await welt.srv.stop();
  }
});

test("ERSATZ-KUENDIGUNG-2: kommt die Meldung von Stripe zum Ende des Abos nie an, holt der nächste Abgleich es nach: Nummer weg, Mail raus, keine Anrufe mehr", ZEITGRENZE, async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  const welt = await starteWelt(t);
  try {
    const kundin = await kundinMitNummer(welt, "kundin.ohne-meldung@last.invalid");
    await kuendige(welt, kundin);
    await mailMitBetreff(welt, MAIL_BESTAETIGUNG);
    await welt.srv.stop();
    await periodeEndet(welt, kundin);

    await welt.starteHermes();
    await welt.srv.hintergrund.starte("abgleich");

    const schluss = await mailMitBetreff(welt, MAIL_ENDE);
    assert.deepEqual(schluss.to, [{ email: kundin.email }]);
    await warteAufFreigabe(welt);
    const anruf = await werkzeug({ ...kundin.mcp, srv: welt.srv }, "place_call", WEITERER_ANRUF);
    assert.equal(anruf.fehler, true, `Hermes lehnt einen neuen Anruf ab: ${anruf.text}`);
  } finally {
    await welt.srv.stop();
  }
});
