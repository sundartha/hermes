import assert from "node:assert/strict";
import { after, test } from "node:test";

import { seedState, seedCall, mcpPost, readToolResult, toolCall, DOMESTIC_TEST_NUMBER } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { starteBetterStackAttrappe, starteEingangOhneAnnahme } from "../gemeinsam/better-stack-attrappe.mjs";
import { TELNYX_MESSZEILE_SCHLUESSEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { starteErfolgreicheAttrappe } from "../gemeinsam/vorspann-fahrzeug.js";
import { starteAttrappe } from "./attrappen-server.js";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const KURZER_TAKT_MS = 50;
const TAG_MS = 86_400_000;
const FENSTER_MS = 3_600_000;
const WIEDERHOLUNG_MS = 200;
const TAKTE_NACH_FRIST = Math.ceil(WIEDERHOLUNG_MS / KURZER_TAKT_MS) + 2;
const HOLD_SCHWELLE_MS = 60_000;
const GEHEIMER_PFAD = "geheimer-eingang-q7x9";
const GRUND = "not-placed:invite-403";
const HOLD_PRAEFIX = "hold:platform_number_in_use:";
const HALT_NUMMER = "+493012345000";
const ZIEL = "+4915112345678";
const SMS_ZIEL = "+491711234567";
const MAIL_ZIEL = "betreiber@waechter.invalid";
const PLATTFORMBINDUNG_SQL = `INSERT INTO platform_number_use (id, e164, purpose, provider, tenant_id, provider_number_id, bound_at, released_at, note)
  VALUES ('pnu_halt', $1, 'outbound_ani', 'telnyx', NULL, NULL, $2, NULL, NULL) RETURNING id`;

const geoeffnet = [];
after(async () => {
  await Promise.all(geoeffnet.map((schliessen) => schliessen()));
});

async function starteZaehler() {
  const anfragen = [];
  const attrappe = await starteAttrappe((req, res) => {
    req.resume();
    req.on("end", () => {
      anfragen.push(req.url);
      res.writeHead(HTTP_OK, { "content-type": "application/json" });
      res.end("{}");
    });
  });
  geoeffnet.push(attrappe.close);
  return { ...attrappe, anfragen };
}

async function starteEingang(optionen) {
  const eingang = await starteBetterStackAttrappe(optionen);
  geoeffnet.push(eingang.close);
  return eingang;
}

function takt() {
  return [
    "const takt = Number(process.env.COST_TRUING_SWEEP_INTERVAL_MS);",
    "const echtesIntervall = globalThis.setInterval;",
    "const starts = new Map();",
    "let gemeldet = 0;",
    "function gezaehlt(fn) {",
    "  starts.set(fn, 0);",
    "  return (...args) => {",
    "    starts.set(fn, starts.get(fn) + 1);",
    "    const minimum = Math.min(...starts.values());",
    "    if (minimum > gemeldet) { gemeldet = minimum; console.log(`[takt] minimum=${minimum}`); }",
    "    return fn(...args);",
    "  };",
    "}",
    `globalThis.setInterval = (fn, ms, ...rest) => (ms === takt ? echtesIntervall(gezaehlt(fn), ${KURZER_TAKT_MS}, ...rest) : echtesIntervall(fn, ms, ...rest));`,
    "const echtesFetch = globalThis.fetch;",
    `globalThis.fetch = (url, optionen) => echtesFetch(String(url).replace("https://api.brevo.com", process.env.TEST_BREVO_URL), optionen);`,
  ].join("\n");
}

function umgebung({ telnyx, brevo, adresse, zusatz = {} }) {
  return {
    COST_TRUING_SWEEP_INTERVAL_MS: "61000",
    OUTAGE_ALERT_WINDOW_MS: String(FENSTER_MS),
    OUTAGE_ALERT_MIN_FAILURES: "2",
    OUTAGE_ALERT_RETRY_MS: String(WIEDERHOLUNG_MS),
    OUTAGE_ALERT_SELF_TEST_INTERVAL_MS: "0",
    PLATFORM_HOLD_ESCALATION_MAX_AGE_MS: "0",
    INBOUND_OUTAGE_ALERT_WINDOW_MS: "0",
    PLATFORM_ALERT_MAIL_TO: MAIL_ZIEL,
    PLATFORM_ALERT_SMS_TO: SMS_ZIEL,
    BETTERSTACK_ALERT_URL: adresse,
    BREVO_API_KEY: "waechter-mail-schluessel",
    MAIL_FROM: "hermes@waechter.invalid",
    TELNYX_API_KEY: TELNYX_MESSZEILE_SCHLUESSEL,
    TELNYX_API_BASE: telnyx.url,
    NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(takt())}`,
    TEST_BREVO_URL: brevo.url,
    ...zusatz,
  };
}

async function mitServer({ nachStart = async (srv) => srv, ...optionen }, ablauf) {
  let srv = await starteHermesAufTestdatenbank(optionen);
  try {
    srv = await nachStart(srv);
    return await ablauf(srv);
  } catch (fehler) {
    throw new Error(`${fehler.message}\n${srv.stdout}`, { cause: fehler });
  } finally {
    await srv.stop();
  }
}

function ausfallStand() {
  const stand = seedState();
  const von = { from: DOMESTIC_TEST_NUMBER.e164, to: ZIEL, status: "active" };
  stand.calls = [1, 2, 3].map((nr) => seedCall({ id: `call_aus_${nr}`, ...von }));
  return stand;
}

function haltStand() {
  const seit = new Date(Date.now() - 2 * TAG_MS).toISOString();
  return seedState({
    tenants: [{ id: "t_halt", numberReleasePending: true, suspendedAt: seit }],
    numbers: [{ id: "n_halt", tenantId: "t_halt", status: "active", provider: "telnyx", providerNumberId: "ext_halt", e164: HALT_NUMMER }],
  });
}

async function plattformBindungEintragen(srv) {
  const eingetragen = await srv.sql(PLATTFORMBINDUNG_SQL, [HALT_NUMMER, new Date().toISOString()]);
  assert.deepEqual(eingetragen.rows, [{ id: "pnu_halt" }], "die Halt-Nummer ist als Plattform-Absender gebunden");
  return srv;
}

const abgelehnt = { CallStatus: "failed", SipHangupCause: "403" };
const meldeEnde = (srv, id) =>
  abrufMitFrist(`${srv.localUrl}/voice/status?callId=${id}`, { method: "POST", body: new URLSearchParams(abgelehnt) }).then((antwort) =>
    assert.equal(antwort.status, HTTP_OK),
  );
const markerIn = (stand, code) => stand.outageAlerts.find((alert) => alert.code === code);
const marker = async (srv, code) => markerIn(await srv.leseSpeicher(), code);
const standBis = (t, srv, bedingung) => srv.warteBis(t, async () => bedingung(await srv.leseSpeicher()));
const nurAusfall = (eingang) => eingang.meldungen.filter(({ id }) => id === GRUND);
const nurHold = (eingang) => eingang.meldungen.filter(({ id }) => id.startsWith(HOLD_PRAEFIX));
const meldungenBis = (t, { srv, eingang }, bedingung) => srv.warteBis(t, bedingung, [eingang.ereignisse]);
const taktStand = (srv) => Math.max(0, ...[...srv.stdout.matchAll(/\[takt\] minimum=(\d+)/g)].map((treffer) => Number(treffer[1])));
const nachTakten = (t, srv, anzahl = TAKTE_NACH_FRIST) => {
  const ziel = taktStand(srv) + anzahl;
  return srv.warteBis(t, () => taktStand(srv) >= ziel);
};

async function ohneNebenkanaele({ telnyx, brevo }) {
  assert.deepEqual(telnyx.anfragen.filter((pfad) => pfad === "/v2/messages"), [], "keine SMS");
  assert.deepEqual(brevo.anfragen.filter((pfad) => pfad === "/v3/smtp/email"), [], "keine Mail");
}

async function ausfallServer(optionen, ablauf) {
  const [telnyx, brevo, eingang] = await Promise.all([starteZaehler(), starteZaehler(), starteEingang(optionen)]);
  const env = umgebung({ telnyx, brevo, adresse: `${eingang.url}/${GEHEIMER_PFAD}` });
  return mitServer({ env, seed: ausfallStand() }, (srv) => ablauf({ srv, telnyx, brevo, eingang }));
}

test("S1: der zweite nicht gestartete Anruf meldet genau einen alert-Vorfall, nichts per SMS oder Mail", { timeout: ZEITGRENZE_MS }, (t) =>
  ausfallServer({}, async ({ srv, telnyx, brevo, eingang }) => {
    await meldeEnde(srv, "call_aus_1");
    await standBis(t, srv, (stand) => markerIn(stand, GRUND));
    await eingang.schranke();
    assert.deepEqual(nurAusfall(eingang), []);
    await meldeEnde(srv, "call_aus_2");
    await meldungenBis(t, { srv, eingang }, () => nurAusfall(eingang).length === 1);
    await standBis(t, srv, (stand) => markerIn(stand, GRUND).reportedAt);
    await eingang.schranke();
    const [meldung] = nurAusfall(eingang);
    assert.equal(nurAusfall(eingang).length, 1);
    assert.equal(meldung.methode, "POST");
    assert.equal(meldung.status, "alert");
    assert.equal((await marker(srv, GRUND)).deliveredChannels, "better-stack");
    await ohneNebenkanaele({ telnyx, brevo });
  }),
);

test("S11: lehnt der Eingang mit 500 ab, geht nach der Wiederholfrist derselbe Vorfall erneut, die Adresse bleibt aus der Ausgabe", { timeout: ZEITGRENZE_MS }, (t) =>
  ausfallServer({ antwortStatus: 500 }, async ({ srv, eingang }) => {
    await meldeEnde(srv, "call_aus_1");
    await meldeEnde(srv, "call_aus_2");
    await meldungenBis(t, { srv, eingang }, () => nurAusfall(eingang).length === 1);
    assert.equal((await marker(srv, GRUND)).reportedAt, null);
    await nachTakten(t, srv);
    await meldeEnde(srv, "call_aus_3");
    await meldungenBis(t, { srv, eingang }, () => nurAusfall(eingang).length === 2);
    assert.deepEqual(nurAusfall(eingang).map(({ id, status }) => [id, status]), [[GRUND, "alert"], [GRUND, "alert"]]);
    assert.ok(srv.stdout.includes(`Better-Stack-Meldung ${GRUND} nicht zugestellt: HTTP 500`), srv.stdout);
    assert.ok(!srv.stdout.includes(GEHEIMER_PFAD), srv.stdout);
    assert.ok(!srv.stdout.includes(new URL(eingang.url).host), srv.stdout);
  }),
);

test("S11: nahm der Eingang die Meldung mit 2xx an, folgt nach der Wiederholfrist keine zweite", { timeout: ZEITGRENZE_MS }, (t) =>
  ausfallServer({ antwortStatus: 204 }, async ({ srv, eingang }) => {
    await meldeEnde(srv, "call_aus_1");
    await meldeEnde(srv, "call_aus_2");
    await meldungenBis(t, { srv, eingang }, () => nurAusfall(eingang).length === 1);
    await nachTakten(t, srv);
    await meldeEnde(srv, "call_aus_3");
    await standBis(t, srv, (stand) => anrufEnde(stand, "call_aus_3"));
    await eingang.schranke();
    assert.equal(nurAusfall(eingang).length, 1);
  }),
);

const anrufEnde = (stand, id) => {
  const anruf = stand.calls.find((call) => call.id === id);
  return anruf?.endedAt;
};

const ANRUFAUFTRAG = {
  to: "+4917312345678",
  objective: "Termin vereinbaren",
  opening_sentence: "Es geht um Folgendes: Termin vereinbaren.",
  language: "de",
};

test("S17: ein Eingang ohne Listener laesst place_call durch, die Ausgabe nennt weder Adresse noch Pfad", { timeout: ZEITGRENZE_MS }, async (t) => {
  const stillgelegt = await starteEingangOhneAnnahme();
  geoeffnet.push(stillgelegt.close);
  const adresse = stillgelegt.url;
  const host = stillgelegt.host;
  const [anbieter, brevo] = await Promise.all([starteErfolgreicheAttrappe("s17", [BOOTSTRAP_TENANT_ID]), starteZaehler()]);
  geoeffnet.push(anbieter.close);
  const zusatz = { ...anbieter.env, SKIP_TWILIO_SIGNATURE_CHECK: "true" };
  const gewaehlt = () => anbieter.attrappe.waehlaufrufe.map(({ to }) => to);
  await mitServer({ env: umgebung({ telnyx: anbieter.attrappe, brevo, adresse, zusatz }), seed: ausfallStand() }, async (srv) => {
    await meldeEnde(srv, "call_aus_1");
    await meldeEnde(srv, "call_aus_2");
    await srv.warteBis(t, () => srv.stdout.includes(`Better-Stack-Meldung ${GRUND} nicht zugestellt: `));
    assert.ok(!srv.stdout.includes(GEHEIMER_PFAD), srv.stdout);
    assert.ok(!srv.stdout.includes(host), srv.stdout);
    assert.equal((await marker(srv, GRUND)).reportedAt, null);
    const anruf = await readToolResult(await mcpPost(`${srv.localUrl}/mcp`, null, toolCall("place_call", ANRUFAUFTRAG)));
    assert.ok(!anruf.isError, `place_call startet trotz gescheiterter Meldung: ${JSON.stringify(anruf)}`);
    await srv.warteBis(t, () => gewaehlt().length > 0, [anbieter.attrappe.ereignisse]);
    assert.deepEqual(gewaehlt(), ["+4917312345678"], "der Angerufene wird genau einmal gewaehlt");
  });
});

async function holdServer(optionen, ablauf) {
  const [telnyx, brevo, eingang] = await Promise.all([starteZaehler(), starteZaehler(), starteEingang(optionen)]);
  const zusatz = { PLATFORM_HOLD_ESCALATION_MAX_AGE_MS: String(HOLD_SCHWELLE_MS) };
  const env = umgebung({ telnyx, brevo, adresse: eingang.url, zusatz });
  return mitServer({ env, seed: haltStand(), nachStart: plattformBindungEintragen }, (srv) => ablauf({ srv, telnyx, brevo, eingang }));
}

test("S19: eine zu lange haengende Rufnummern-Freigabe meldet genau einen alert-Vorfall und wiederholt ihn nach Annahme nicht", { timeout: ZEITGRENZE_MS }, (t) =>
  holdServer({}, async ({ srv, telnyx, brevo, eingang }) => {
    await meldungenBis(t, { srv, eingang }, () => nurHold(eingang).length === 1);
    await standBis(t, srv, (stand) => markerIn(stand, `${HOLD_PRAEFIX}n_halt`)?.reportedAt);
    await nachTakten(t, srv);
    await eingang.schranke();
    const [meldung] = nurHold(eingang);
    assert.equal(nurHold(eingang).length, 1);
    assert.equal(meldung.status, "alert");
    assert.equal(meldung.id, `${HOLD_PRAEFIX}n_halt`);
    await ohneNebenkanaele({ telnyx, brevo });
  }),
);

test("S12: lehnt der Eingang die Hold-Meldung mit 500 ab, geht beim naechsten Takt nach der Wiederholfrist derselbe Vorfall erneut", { timeout: ZEITGRENZE_MS }, (t) =>
  holdServer({ antwortStatus: 500 }, async ({ srv, eingang }) => {
    await meldungenBis(t, { srv, eingang }, () => nurHold(eingang).length >= 2);
    const [erste, zweite] = nurHold(eingang);
    assert.equal(zweite.id, erste.id);
    assert.equal(zweite.status, "alert");
  }),
);
