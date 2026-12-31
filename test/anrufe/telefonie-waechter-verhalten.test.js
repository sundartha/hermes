import { test, after } from "node:test";
import assert from "node:assert/strict";
import { seedState, seedCall, DOMESTIC_TEST_NUMBER } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { starteAttrappe } from "./attrappen-server.js";
import { starteBetterStackAttrappe } from "../gemeinsam/better-stack-attrappe.mjs";
import { TELNYX_MESSZEILE_SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";
const HTTP_OK = 200;
const HTTP_CREATED = 201;
const TAG_MS = 86_400_000;
const ZEITGRENZE_MS = 120_000;
const SMS_ZIEL = "+491711234567";
const MAIL_ZIEL = "betreiber@waechter.invalid";
const HALT_NUMMER = "+493012345000";
const EIMER_SELBSTTEST = "self-test:alert-channel";
const EIMER_HALT = "hold:platform_number_in_use:n_halt";
const KOPF = "Hermes Betriebsmeldung\n";
const SELBSTTEST_TEXT = `${KOPF}Alarmkanal funktioniert (Selbsttest)`;
const HALT_TEXT = `${KOPF}klasse=platform_number_in_use kuendigungen=1 nummern=1 warten seit ueber der Eskalations-Schwelle auf die Freigabe einer Rufnummer`;
const ZIEL = "+4915112345678";
const geoeffnet = [];
after(async () => {
  await Promise.all(geoeffnet.map((schliessen) => schliessen()));
});
async function starteAnbieter(behandle) {
  const anfragen = [];
  const attrappe = await starteAttrappe((req, res) => {
    let koerper = "";
    req.on("data", (stueck) => (koerper += stueck));
    req.on("end", () => behandle({ req, res, koerper, anfragen }));
  });
  geoeffnet.push(attrappe.close);
  return { ...attrappe, anfragen };
}
const antworte = (res, status) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end("{}");
};
async function starteTelnyx() {
  return starteAnbieter(({ req, res, koerper, anfragen }) => {
    anfragen.push({ pfad: req.url, koerper: koerper ? JSON.parse(koerper) : null });
    antworte(res, HTTP_OK);
  });
}
async function starteMail({ halten = false } = {}) {
  const wartende = [];
  const mails = [];
  const anbieter = await starteAnbieter(({ req, res, koerper }) => {
    if (req.method !== "POST" || req.url !== "/v3/smtp/email") return antworte(res, HTTP_OK);
    const mail = JSON.parse(koerper);
    mails.push({ an: mail.to[0].email, betreff: mail.subject, text: mail.textContent });
    if (halten) wartende.push(res);
    else antworte(res, HTTP_CREATED);
  });
  return { ...anbieter, mails, freigeben: () => wartende.splice(0).forEach((res) => antworte(res, HTTP_CREATED)) };
}
const mailUmleitung = (mailUrl) => `const echtesFetch = globalThis.fetch;
globalThis.fetch = (url, optionen) => echtesFetch(String(url).replace("https://api.brevo.com", ${JSON.stringify(mailUrl)}), optionen);`;
function serverUmgebung({ telnyx, mail, eingang, zusatz = {} }) {
  return {
    OUTAGE_ALERT_WINDOW_MS: String(TAG_MS),
    OUTAGE_ALERT_SELF_TEST_INTERVAL_MS: String(TAG_MS),
    PLATFORM_HOLD_ESCALATION_MAX_AGE_MS: String(TAG_MS),
    PLATFORM_ALERT_MAIL_TO: MAIL_ZIEL,
    PLATFORM_ALERT_SMS_TO: SMS_ZIEL,
    BETTERSTACK_ALERT_URL: eingang.url,
    BREVO_API_KEY: "waechter-mail-schluessel",
    MAIL_FROM: "hermes@waechter.invalid",
    TELNYX_API_KEY: TELNYX_MESSZEILE_SCHLUESSEL,
    TELNYX_API_BASE: telnyx.url,
    NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(mailUmleitung(mail.url))}`,
    ...zusatz,
  };
}
const vorTagen = (tage) => new Date(Date.now() - tage * TAG_MS).toISOString();
const PLATTFORMBINDUNG_SQL = `INSERT INTO platform_number_use (id, e164, purpose, provider, tenant_id, provider_number_id, bound_at, released_at, note)
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`;
function haltStand() {
  const seed = seedState({
    tenants: [{ id: "t_halt", numberReleasePending: true, suspendedAt: vorTagen(2) }],
    numbers: [{ id: "n_halt", tenantId: "t_halt", status: "active", provider: "telnyx", providerNumberId: "ext_halt", e164: HALT_NUMMER }],
  });
  const bindung = { id: "pnu_halt", e164: HALT_NUMMER, purpose: "outbound_ani", provider: "telnyx", tenantId: null, providerNumberId: null, boundAt: new Date().toISOString(), releasedAt: null, note: null };
  const vorStart = [{ text: PLATTFORMBINDUNG_SQL, werte: Object.values(bindung) }];
  return { seed, vorStart };
}
async function mitServer(optionen, ablauf) {
  const srv = await starteHermesAufTestdatenbank(optionen);
  try {
    return await ablauf(srv);
  } catch (fehler) {
    throw new Error(`${fehler.message}\n${srv.stdout}`, { cause: fehler });
  } finally {
    await srv.stop();
  }
}
const anruf = async (srv, id) => (await srv.leseSpeicher()).calls.find((call) => call.id === id);
const marker = async (srv, code) => (await srv.leseSpeicher()).outageAlerts.find((alert) => alert.code === code);
const mailsMit = (mail, teil) => mail.mails.filter(({ text }) => text.includes(teil));
const smsKoerper = (telnyx) => telnyx.anfragen.filter(({ pfad }) => pfad === "/v2/messages").map(({ koerper }) => koerper);
const gleich = (ist, soll, text = "") => assert.ok(JSON.stringify(ist) === JSON.stringify(soll), `${text} ist=${JSON.stringify(ist)} soll=${JSON.stringify(soll)}`.slice(0, 1500));
const alarmSms = (telnyx) => smsKoerper(telnyx).filter(({ text }) => text.startsWith(KOPF));
const standBis = (t, { srv, eingang }, bedingung) => srv.warteBis(t, bedingung, [eingang.ereignisse]);

async function starteEingang(optionen) {
  const eingang = await starteBetterStackAttrappe(optionen);
  geoeffnet.push(eingang.close);
  return eingang;
}
const eigeneMails = (mail) => mailsMit(mail, KOPF);
const VON_ANDEREN_LAEUFEN = /^(?:kosten|preisliste):/;
const ohneAndereLaeufe = (eingang) => eingang.meldungen.filter(({ id }) => !VON_ANDEREN_LAEUFEN.test(id));

const LAEUFE = ["outage-selftest", "outage-hold-escalation"];
const starteLaeufe = (srv) => Promise.all(LAEUFE.map((lauf) => srv.hintergrund.starte(lauf)));

test("Selbsttest und zu lange haengende Rufnummer: der Betreiber bekommt je einen Vorfall, und erst nach der Zustellung gilt er als gemeldet", { timeout: ZEITGRENZE_MS }, async (t) => {
  const [telnyx, mail, eingang] = await Promise.all([starteTelnyx(), starteMail(), starteEingang({ halten: true })]);
  const env = serverUmgebung({ telnyx, mail, eingang });
  await mitServer({ env, ...haltStand() }, async (srv) => {
    const laeufe = starteLaeufe(srv);
    await standBis(t, { srv, eingang }, () => ohneAndereLaeufe(eingang).length === 2);
    for (const code of [EIMER_SELBSTTEST, EIMER_HALT]) {
      const { reportedAt, deliveredChannels } = await marker(srv, code);
      assert.deepEqual({ reportedAt, deliveredChannels }, { reportedAt: null, deliveredChannels: null }, `${code}: vor der Zustellung nichts als gemeldet`);
    }
    eingang.freigeben();
    await laeufe;
    for (const code of [EIMER_SELBSTTEST, EIMER_HALT]) {
      const { reportedAt, deliveredChannels } = await marker(srv, code);
      assert.equal(deliveredChannels, "better-stack", code);
      assert.notEqual(reportedAt, null, code);
    }
    gleich(ohneAndereLaeufe(eingang).map(({ id, status, text }) => [id, status, text]).sort(), [
      [EIMER_HALT, "alert", HALT_TEXT],
      [EIMER_SELBSTTEST, "alert", SELBSTTEST_TEXT],
    ]);
    gleich(eigeneMails(mail), [], "keine Mail");
    gleich(alarmSms(telnyx), [], "keine SMS");
  });
});

function ausfallStand() {
  const stand = seedState();
  const von = { from: DOMESTIC_TEST_NUMBER.e164, to: ZIEL, status: "active" };
  stand.calls = [
    ...[1, 2, 3].map((nr) => seedCall({ id: `call_aus_${nr}`, ...von })),
    seedCall({ id: "call_besetzt", ...von }),
    seedCall({ id: "call_ein", direction: "inbound", from: ZIEL, to: DOMESTIC_TEST_NUMBER.e164, answeredAt: vorTagen(0), transcript: [] }),
  ];
  return stand;
}
const meldeEnde = (srv, id, felder) =>
  abrufMitFrist(`${srv.localUrl}/voice/status?callId=${id}`, { method: "POST", body: new URLSearchParams(felder) }).then((antwort) =>
    assert.equal(antwort.status, HTTP_OK),
  );

test("Lehnt der Anbieter mehrere Anrufe ab, bekommt der Betreiber genau einen Vorfall; besetzte und eingehende Anrufe loesen keinen aus", { timeout: ZEITGRENZE_MS }, async (t) => {
  const [telnyx, mail, eingang] = await Promise.all([starteTelnyx(), starteMail(), starteEingang()]);
  const zusatz = { OUTAGE_ALERT_MIN_FAILURES: "2", OUTAGE_ALERT_RETRY_MS: "0", INBOUND_OUTAGE_ALERT_WINDOW_MS: String(TAG_MS), OUTAGE_ALERT_SELF_TEST_INTERVAL_MS: "0", PLATFORM_HOLD_ESCALATION_MAX_AGE_MS: "0" };
  const env = serverUmgebung({ telnyx, mail, eingang, zusatz });
  const ausfallMeldungen = () => eingang.meldungen.filter(({ id }) => id === "not-placed:invite-403");
  await mitServer({ env, seed: ausfallStand() }, async (srv) => {
    const abgelehnt = { CallStatus: "failed", SipHangupCause: "403" };
    await meldeEnde(srv, "call_besetzt", { CallStatus: "busy" });
    await meldeEnde(srv, "call_ein", { CallStatus: "completed" });
    await meldeEnde(srv, "call_aus_1", abgelehnt);
    await standBis(t, { srv, eingang }, () => marker(srv, "not-placed:invite-403"));
    await eingang.schranke();
    gleich(ausfallMeldungen(), [], "der Erstbefund meldet nichts");
    await meldeEnde(srv, "call_aus_2", abgelehnt);
    await standBis(t, { srv, eingang }, () => ausfallMeldungen().length === 1);
    await standBis(t, { srv, eingang }, async () => (await marker(srv, "not-placed:invite-403")).reportedAt);
    await meldeEnde(srv, "call_aus_3", abgelehnt);
    await standBis(t, { srv, eingang }, async () => (await anruf(srv, "call_aus_3")).endedAt);
    await eingang.schranke();
    const alarm = `${KOPF}klasse=not-placed:invite-403 fehler=2 versuche=3 erfolge=0 tenants=1 fenster_min=1440 regel=alarm`;
    gleich(ausfallMeldungen().map(({ status, text }) => [status, text]), [["alert", alarm]]);
    assert.equal((await marker(srv, "not-placed:invite-403")).deliveredChannels, "better-stack");
    gleich(eigeneMails(mail), [], "keine Mail");
    gleich(alarmSms(telnyx), [], "keine SMS");
    const codes = (await srv.leseSpeicher()).outageAlerts.map((alert) => alert.code);
    gleich(codes.filter((code) => !VON_ANDEREN_LAEUFEN.test(code)), ["not-placed:invite-403"]);
  });
});

test("Ohne Adresse fuer Vorfaelle: der Alarm gilt nicht als zugestellt und wird weder per Mail noch per SMS ersetzt", { timeout: ZEITGRENZE_MS }, async () => {
  const [telnyx, mail, eingang] = await Promise.all([starteTelnyx(), starteMail(), starteEingang()]);
  const env = { ...serverUmgebung({ telnyx, mail, eingang }), BETTERSTACK_ALERT_URL: "" };
  await mitServer({ env, ...haltStand() }, async (srv) => {
    await starteLaeufe(srv);
    for (const code of [EIMER_HALT, EIMER_SELBSTTEST]) {
      assert.equal((await marker(srv, code)).reportedAt, null, code);
      assert.equal((await marker(srv, code)).deliveredChannels, null, code);
    }
    gleich(eingang.meldungen, []);
    assert.deepEqual(mail.mails, []);
    assert.deepEqual(smsKoerper(telnyx), []);
  });
});
