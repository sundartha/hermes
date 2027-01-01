import { test, mock, after } from "node:test";
import { EventEmitter } from "node:events";
import assert from "node:assert/strict";
import http from "node:http";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { auflegenUeber } from "../anrufe/auflegen-ueber-attrappe.js";

import { OTLP_MESSWERTE_TOKEN as TOKEN } from "../gemeinsam/erfundene-geheimnisse.js";
const BENUTZER = "123456";
const HTTP_OK = 200;
const HTTP_NICHT_VERARBEITBAR = 422;
const HTTP_FEHLER = 500;
const ZAEHLER = "hermes.anbieter.aufrufe";
const telnyxLehntAb = (code) => ({ status: HTTP_NICHT_VERARBEITBAR, koerper: { errors: [{ code, title: "Ablehnung" }] } });
const LEITUNG_SCHON_BEENDET = telnyxLehntAb("90018");
const LEITUNG_UNBEKANNT = telnyxLehntAb("90015");
const LEITUNG_IN_FALSCHEM_ZUSTAND = telnyxLehntAb("90014");
const SOLL_RUFNUMMER = "+4930123456";
const HOECHSTDAUER_S = 60;
const ZEITGRENZE_MS = 120_000;

const telnyx = {
  anfragen: [],
  anrufStart: { status: HTTP_OK, koerper: { sid: "CAmessung_start" } },
  auflegen: { status: HTTP_OK, koerper: {} },
};

const telnyxStub = http.createServer(async (req, res) => {
  let rumpf = "";
  for await (const stueck of req) rumpf += stueck;
  telnyx.anfragen.push({ methode: req.method, pfad: req.url, rumpf });
  let antwort = { status: HTTP_OK, koerper: { data: [] } };
  if (req.url.startsWith("/v2/texml/calls/")) antwort = telnyx.anrufStart;
  else if (req.url.startsWith("/v2/texml/Accounts/") || req.url.endsWith("/actions/hangup")) antwort = telnyx.auflegen;
  res.writeHead(antwort.status, { "content-type": "application/json" });
  res.end(JSON.stringify(antwort.koerper));
});
await new Promise((bereit) => telnyxStub.listen(0, "127.0.0.1", bereit));
process.env.TELNYX_API_BASE = `http://127.0.0.1:${telnyxStub.address().port}`;
process.env.TELNYX_API_KEY = "KEYtest-anrufsteuerung";
process.env.TELNYX_CONNECTION_ID = "conn_test";
process.env.TELNYX_ACCOUNT_SID = "acct_test";

const helfer = await import("../helpers.js");
const { seedCall, seedState, schalteNebenkanaeleAb } = helfer;
const MANDANT = seedCall().tenantId;
schalteNebenkanaeleAb();
const { oeffneFassadeAufTestdatenbank, warteBis } = await import("../pg-helpers.js");
const { saeeBestand } = await import("../gemeinsam/testdatenbank-bestand.js");
const { speicher: store, db } = await oeffneFassadeAufTestdatenbank();
await saeeBestand(
  db,
  seedState({
    calls: [
      ...["b13", "b14"].map((kennung) =>
        seedCall({ id: `anruf_${kennung}`, twilioSid: `CA_${kennung}`, provider: "telnyx", maxDurationS: HOECHSTDAUER_S }),
      ),
      seedCall({ id: "anruf_schon_beendet", twilioSid: null, callControlId: "cc_schon_beendet", provider: "telnyx", maxDurationS: HOECHSTDAUER_S }),
    ],
  }),
);
const { starteTelemetrie } = await import("../../src/utils/telemetrie.ts");
const { makeLeitungsplaetze } = await import("../gemeinsam/leitungsplaetze-im-speicher.js");
const { appOhneAbhaengigkeiten } = await import("../gemeinsam/app-ohne-abhaengigkeiten.js");
const { voiceControl } = await import("../../src/telephony/registry.ts");
const { config: hermesConfig } = await import("../../src/config.ts");
const ANRUF_FUER = (nummer) => `anruf_${nummer}`;

after(() => new Promise((fertig) => telnyxStub.close(fertig)));

function zuruecksetzen() {
  telnyx.anfragen.length = 0;
  telnyx.anrufStart = { status: HTTP_OK, koerper: { sid: "CAmessung_start" } };
  telnyx.auflegen = { status: HTTP_OK, koerper: {} };
}

function startEmpfaenger() {
  const empfangen = [];
  const empfaenger = http.createServer((req, res) => {
    const teile = [];
    req.on("data", (teil) => teile.push(teil));
    req.on("end", () => {
      empfangen.push(JSON.parse(Buffer.concat(teile).toString("utf8")));
      res.writeHead(HTTP_OK, { "content-type": "application/json" }).end("{}");
    });
  });
  return new Promise((resolve) => {
    empfaenger.listen(0, "127.0.0.1", () => {
      const url = `http://127.0.0.1:${empfaenger.address().port}/otlp`;
      resolve({ url, empfangen, stop: () => new Promise((fertig) => empfaenger.close(fertig)) });
    });
  });
}

const metrikenVon = (exporte, name) =>
  exporte.slice(-1).flatMap((e) =>
    e.resourceMetrics.flatMap((r) => r.scopeMetrics.flatMap((s) => s.metrics.filter((m) => m.name === name))),
  );
const attribute = (punkt) => Object.fromEntries(punkt.attributes.map((a) => [a.key, a.value.stringValue]));
const zaehlerPunkte = (exporte) =>
  metrikenVon(exporte, ZAEHLER).flatMap((m) =>
    m.sum.dataPoints.map((p) => ({ ...attribute(p), wert: Number(p.asInt ?? p.asDouble) })),
  );

async function mitTelemetrie(lauf) {
  const empfaenger = await startEmpfaenger();
  const telemetrie = await starteTelemetrie({
    url: empfaenger.url,
    benutzer: BENUTZER,
    token: TOKEN,
    instanzKennung: "instanz-test",
    version: "test",
    intervallMs: 3_600_000,
  });
  try {
    return await lauf({ telemetrie, empfaenger });
  } finally {
    await telemetrie.stoppe();
    await empfaenger.stop();
  }
}

const haengtBeimErfassen = (telemetrie) => mock.method(telemetrie, "messeAnbieter", () => new Promise(() => {}));

const einGate = {
  name: "fester-kontext",
  run: (ctx) => {
    Object.assign(ctx, {
      requestedBy: "owner",
      tenantId: MANDANT,
      mandate: null,
      context: null,
      fromNumber: SOLL_RUFNUMMER,
      outboundProvider: "telnyx",
      numberRecord: null,
      reserveCents: 0,
      maxDur: HOECHSTDAUER_S,
    });
    return null;
  },
};

async function mitAnrufApp(t, finishCall, lauf) {
  const basis = await appOhneAbhaengigkeiten(t, {
    config: hermesConfig,
    store: { ...store, leitungsplaetze: makeLeitungsplaetze() },
    audit: () => {},
    callFinish: { finishCall },
    auflegen: auflegenUeber(voiceControl),
    lifecycle: { armMaxDurationTimer: () => {}, armReserveReleaseTimer: () => {} },
    outboundGates: [einGate],
    callQuotaDenial: () => null,
    requestTenant: () => MANDANT,
    requireTenant: () => MANDANT,
  });
  const stummgeschaltet = mock.method(console, "error", () => {});
  try {
    return await lauf(basis);
  } finally {
    stummgeschaltet.mock.restore();
  }
}

const auflegeBefehle = () => telnyx.anfragen.filter((a) => a.pfad.startsWith("/v2/texml/Accounts/"));
const keineAbrechnung = () => {};

async function bricheAb(url, kennung) {
  const res = await abrufMitFrist(`${url}/api/calls/${ANRUF_FUER(kennung)}/cancel`, { method: "POST" });
  return { koerper: await res.json() };
}

test("B13: eine haengende Messung haelt cancel_call nicht auf", { timeout: ZEITGRENZE_MS }, async (t) => {
  zuruecksetzen();
  const ergebnis = await mitTelemetrie(async ({ telemetrie }) => {
    haengtBeimErfassen(telemetrie);
    return mitAnrufApp(t, keineAbrechnung, (url) => bricheAb(url, "b13"));
  });
  assert.equal(auflegeBefehle().length, 1);
  assert.match(auflegeBefehle()[0].pfad, /\/Calls\/CA_b13$/);
  assert.deepEqual(ergebnis.koerper, { status: "cancelled" });
});

test("B14: eine haengende Messung haelt die Abrechnung nach einem gescheiterten Auflegen nicht auf", { timeout: ZEITGRENZE_MS }, async (t) => {
  zuruecksetzen();
  telnyx.auflegen = { status: HTTP_FEHLER, koerper: {} };
  const abgerechnet = [];
  const abrechnungen = new EventEmitter();
  const ergebnis = await mitTelemetrie(async ({ telemetrie }) => {
    haengtBeimErfassen(telemetrie);
    return mitAnrufApp(
      t,
      (anruf) => {
        abgerechnet.push(anruf.id);
        abrechnungen.emit("aenderung", "abrechnung");
      },
      async (url) => {
        const antwort = await bricheAb(url, "b14");
        await warteBis(t, { quellen: [abrechnungen] }, () => abgerechnet.length > 0);
        return antwort;
      },
    );
  });
  assert.equal(auflegeBefehle().length, 1);
  assert.deepEqual(ergebnis.koerper, { status: "cancelled" });
  assert.deepEqual(abgerechnet, [ANRUF_FUER("b14")]);
  assert.equal((await store.leseCall(ANRUF_FUER("b14"))).status, "cancelled");
});

async function messungBeimAuflegen(antwort, lauf) {
  zuruecksetzen();
  telnyx.auflegen = antwort;
  const exporte = await mitTelemetrie(async ({ telemetrie, empfaenger }) => {
    await lauf();
    await telemetrie.spuele();
    return empfaenger.empfangen;
  });
  return zaehlerPunkte(exporte).filter(({ anbieter }) => anbieter === "telnyx");
}

test("Ist die Leitung bei Telnyx schon beendet, gelingt das Abbrechen eines Anrufs, und der Betreiber sieht das Auflegen als ok", async (t) => {
  const gemessen = await messungBeimAuflegen(LEITUNG_SCHON_BEENDET, async () => {
    const abbruch = await mitAnrufApp(t, keineAbrechnung, (url) => bricheAb(url, "schon_beendet"));
    assert.deepEqual(abbruch.koerper, { status: "cancelled" });
  });
  assert.deepEqual(telnyx.anfragen.map(({ pfad }) => pfad), ["/v2/calls/cc_schon_beendet/actions/hangup"]);
  assert.deepEqual(gemessen, [{ anbieter: "telnyx", vorgang: "anruf-beenden-callcontrol", ergebnis: "ok", wert: 1 }]);
});

for (const { fall, antwort, ergebnis } of [
  { fall: "kennt Telnyx die Leitung nicht (90015)", antwort: LEITUNG_UNBEKANNT, ergebnis: "ok" },
  { fall: "lehnt Telnyx mit einem anderen Code ab (90014)", antwort: LEITUNG_IN_FALSCHEM_ZUSTAND, ergebnis: "fehler" },
  { fall: "antwortet Telnyx mit 500", antwort: { status: HTTP_FEHLER, koerper: {} }, ergebnis: "fehler" },
]) {
  test(`Auflegen: ${fall}, sieht der Betreiber genau einen Aufruf mit dem Ergebnis ${ergebnis}`, async () => {
    const gemessen = await messungBeimAuflegen(antwort, () => Promise.allSettled([voiceControl("telnyx").endCallViaCallControl("cc_tabelle")]));
    assert.deepEqual(gemessen, [{ anbieter: "telnyx", vorgang: "anruf-beenden-callcontrol", ergebnis, wert: 1 }]);
  });
}
