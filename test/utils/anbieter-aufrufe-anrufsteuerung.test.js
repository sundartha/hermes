import { test, mock, after } from "node:test";
import { EventEmitter } from "node:events";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { operatorAuthPassThrough } from "../operator-route-app.js";
import { auflegenUeber } from "../anrufe/auflegen-ueber-attrappe.js";

import { OTLP_MESSWERTE_TOKEN as TOKEN } from "../gemeinsam/erfundene-geheimnisse.js";
const BENUTZER = "123456";
const HTTP_OK = 200;
const HTTP_NICHT_VERARBEITBAR = 422;
const HTTP_ZU_VIELE = 429;
const HTTP_FEHLER = 500;
const ZAEHLER = "hermes.anbieter.aufrufe";
const DAUER = "hermes.anbieter.dauer";
const GRENZE_ABBRUCH_MS = 1000;
const ZIEL = "+4915100000009";
const NUMMER_IM_FEHLERTEXT = "+4915100000001";
const FEHLERTEXT_SUCHE = `Number ${NUMMER_IM_FEHLERTEXT} rate limited`;
const AUFLEGE_ANTWORTEN = [
  {
    kennung: "schon_beendet",
    fall: "422 mit Code 90018, die Leitung ist schon beendet",
    antwort: { status: HTTP_NICHT_VERARBEITBAR, koerper: { errors: [{ code: "90018", title: "Call has already ended" }] } },
    ergebnis: "ok",
  },
  {
    kennung: "unbekannt",
    fall: "422 mit Code 90015, Telnyx kennt die Leitung nicht",
    antwort: { status: HTTP_NICHT_VERARBEITBAR, koerper: { errors: [{ code: "90015", title: "Invalid Call Control ID" }] } },
    ergebnis: "ok",
  },
  {
    kennung: "andere_ablehnung",
    fall: "422 mit einem anderen Code",
    antwort: { status: HTTP_NICHT_VERARBEITBAR, koerper: { errors: [{ code: "90014", title: "Call is not in a valid state" }] } },
    ergebnis: "fehler",
  },
  {
    kennung: "serverfehler",
    fall: "500",
    antwort: { status: HTTP_FEHLER, koerper: {} },
    ergebnis: "fehler",
  },
];
const BELEG_MIKRO_CENT = 5_000_000;
const SOLL_RUFNUMMER = "+4930123456";
const HOECHSTDAUER_S = 60;
const ZEITGRENZE_MS = 120_000;

const telnyx = {
  anfragen: [],
  anrufStart: { status: HTTP_OK, koerper: { sid: "CAmessung_start" } },
  auflegen: { status: HTTP_OK, koerper: {} },
  suche: { status: HTTP_OK, koerper: { data: [] } },
  belege: () => ({ data: [] }),
};

const telnyxStub = http.createServer(async (req, res) => {
  let rumpf = "";
  for await (const stueck of req) rumpf += stueck;
  telnyx.anfragen.push({ methode: req.method, pfad: req.url, rumpf });
  let antwort = telnyx.suche;
  if (req.url.startsWith("/v2/texml/calls/")) antwort = telnyx.anrufStart;
  else if (req.url.startsWith("/v2/texml/Accounts/") || req.url.endsWith("/actions/hangup")) antwort = telnyx.auflegen;
  else if (req.url.startsWith("/v2/number_orders?")) antwort = { status: HTTP_OK, koerper: { data: [] } };
  else if (req.url.startsWith("/v2/detail_records"))
    antwort = { status: HTTP_OK, koerper: telnyx.belege(new URL(req.url, "http://x").searchParams) };
  res.writeHead(antwort.status, { "content-type": "application/json" });
  res.end(JSON.stringify(antwort.koerper));
});
await new Promise((bereit) => telnyxStub.listen(0, "127.0.0.1", bereit));
process.env.TELNYX_API_BASE = `http://127.0.0.1:${telnyxStub.address().port}`;
process.env.TELNYX_API_KEY = "KEYtest-anrufsteuerung";
process.env.TELNYX_CONNECTION_ID = "conn_test";
process.env.TELNYX_ACCOUNT_SID = "acct_test";
process.env.PROVIDER_CURRENCY = "USD";

const helfer = await import("../helpers.js");
const { seedCall, seedState, schalteNebenkanaeleAb } = helfer;
const MANDANT = seedCall().tenantId;
schalteNebenkanaeleAb();
const { makePgTestStore, oeffneFassadeAufPglite, warteBis } = await import("../pg-helpers.js");
const { saeeBestand } = await import("../gemeinsam/pglite-bestand.js");
const { speicher: store, db } = await oeffneFassadeAufPglite();
await saeeBestand(
  db,
  seedState({
    calls: [
      ...["b13", "b14"].map((kennung) =>
        seedCall({ id: `anruf_${kennung}`, twilioSid: `CA_${kennung}`, provider: "telnyx", maxDurationS: HOECHSTDAUER_S }),
      ),
      ...AUFLEGE_ANTWORTEN.map(({ kennung }) =>
        seedCall({ id: `anruf_${kennung}`, twilioSid: null, callControlId: `cc_${kennung}`, provider: "telnyx", maxDurationS: HOECHSTDAUER_S }),
      ),
    ],
  }),
);
const { withConfigNamespaces } = await import("../config-namespaces-helper.js");
const { starteTelemetrie } = await import("../../src/utils/telemetrie.ts");
const { makeOnboardRoutes } = await import("../../src/kundenkonto/routen/api-onboard.js");
const { appOhneAbhaengigkeiten } = await import("../gemeinsam/app-ohne-abhaengigkeiten.js");
const { kaufAn } = await import("../nummern/kauf-hilfen.js");
const { voiceControl, numberProvisioning } = await import("../../src/telephony/registry.ts");
const { config: hermesConfig } = await import("../../src/config.ts");
const telephonie = hermesConfig.telephony;
const ANRUF_FUER = (nummer) => `anruf_${nummer}`;

after(() => new Promise((fertig) => telnyxStub.close(fertig)));

function zuruecksetzen() {
  telnyx.anfragen.length = 0;
  telnyx.anrufStart = { status: HTTP_OK, koerper: { sid: "CAmessung_start" } };
  telnyx.auflegen = { status: HTTP_OK, koerper: {} };
  telnyx.suche = { status: HTTP_OK, koerper: { data: [] } };
  telnyx.belege = () => ({ data: [] });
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
    store: { ...store, leitungsplaetze: store.makeLeitungsplaetze() },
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

function einrichtungOhneHold(speicher) {
  const lauf = Promise.withResolvers();
  const provisioning = {
    queueProvisioning: async () => ({ ok: true, wert: { jobId: "job_steuerung" } }),
    runProvisioningDrainExclusive: async () => {
      const nummer = (await speicher.nummernbildVon("t_steuerung")).numbers.find((n) => n.tenantId === "t_steuerung");
      const zustandVorDemKauf = nummer?.status;
      const optionen = { countryCode: "US", holdAmountCents: 0, currency: "EUR" };
      await kaufAn(speicher)({ numberId: nummer?.id, tenantId: nummer?.tenantId }, { provisioner: numberProvisioning(), opts: optionen }).catch(() => {});
      lauf.resolve(zustandVorDemKauf);
    },
  };
  return { provisioning, bereit: lauf.promise };
}

async function einrichtungStarten() {
  const { store: speicher } = await makePgTestStore();
  const { provisioning, bereit } = einrichtungOhneHold(speicher);
  const app = express();
  app.use(express.json());
  app.use(
    makeOnboardRoutes({
      store: speicher,
      config: withConfigNamespaces({
        maxNumbers: 10,
        maxNumbersPerTenant: 1,
        provisioningEnabled: true,
        provisioningCountry: "DE",
        forceNumberCountry: "",
        geoEnabled: false,
        defaultTenantBudgetCents: 0,
      }),
      audit: () => {},
      provisioning,
      operatorAuth: operatorAuthPassThrough(),
    }),
  );
  const server = await new Promise((r) => {
    const s = app.listen(0, "127.0.0.1", () => r(s));
  });
  try {
    await abrufMitFrist(`http://127.0.0.1:${server.address().port}/api/onboard`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tenantId: "t_steuerung" }),
    });
    assert.equal(await bereit, "provisioning", "die angeforderte Nummer ist vor dem Kauf im Zustand provisioning");
  } finally {
    await new Promise((r) => server.close(r));
  }
}

test("S7: weder Nummern noch Fehlertext tauchen im Export auf, die Label-Namen sind fest", async () => {
  zuruecksetzen();
  telnyx.suche = {
    status: HTTP_ZU_VIELE,
    koerper: { errors: [{ code: "99999", title: FEHLERTEXT_SUCHE }] },
  };
  const exporte = await mitTelemetrie(async ({ telemetrie, empfaenger }) => {
    await einrichtungStarten();
    await telemetrie.spuele();
    return empfaenger.empfangen;
  });
  const roh = JSON.stringify(exporte);
  for (const verboten of [NUMMER_IM_FEHLERTEXT, ZIEL, "rate limited"]) assert.ok(!roh.includes(verboten), verboten);
  const sortiert = (liste) => liste.sort((a, b) => a.vorgang.localeCompare(b.vorgang));
  assert.deepEqual(sortiert(zaehlerPunkte(exporte).filter((punkt) => punkt.vorgang === "nummern-suchen")), [
    { anbieter: "telnyx", vorgang: "nummern-suchen", ergebnis: "429", wert: 1 },
  ]);
  const [zaehler] = metrikenVon(exporte, ZAEHLER);
  const [dauer] = metrikenVon(exporte, DAUER);
  const labelNamen = (metrik, punkte) => [...new Set(punkte.flatMap((p) => p.attributes.map((a) => a.key)))].sort();
  assert.deepEqual(labelNamen(zaehler, zaehler.sum.dataPoints), ["anbieter", "ergebnis", "vorgang"]);
  assert.deepEqual(labelNamen(dauer, dauer.histogram.dataPoints), ["anbieter", "vorgang"]);
});

const BELEGZEIT = "2026-11-10T12:00:00.000Z";
const CALL_BEGINN = "2026-11-10T11:58:00.000Z";
const CALL_ENDE = "2026-11-10T12:01:00.000Z";

function belegeFuerAnruf() {
  const zeit = BELEGZEIT;
  telnyx.belege = (abfrage) => {
    const typ = abfrage.get("filter[record_type]");
    if (typ !== "sip-trunking" && typ !== "call-control") return { data: [] };
    return {
      data: [
        {
          record_type: typ,
          cost: typ === "sip-trunking" ? "0.05" : "0",
          currency: "USD",
          telnyx_session_id: "sess_steuerung",
          call_control_id: "cc_steuerung",
          started_at: zeit,
          finished_at: zeit,
          billed_sec: 120,
        },
      ],
    };
  };
}

async function belegeAbrufen({ mitMessung, ohneSchluessel = false }) {
  zuruecksetzen();
  belegeFuerAnruf();
  const gespeicherterSchluessel = telephonie.telnyxApiKey;
  if (ohneSchluessel) telephonie.telnyxApiKey = "";
  const stummgeschaltet = mock.method(console, "log", () => {});
  const abrufen = async () => {
    const steuerung = voiceControl("telnyx");
    const pool = await steuerung.fetchCostRecordPool({});
    const zugeordnet = steuerung.assignCostRecords(pool, {
      legId: "cc_steuerung",
      startedAt: CALL_BEGINN,
      endedAt: CALL_ENDE,
    });
    return { pool, zugeordnet };
  };
  try {
    if (!mitMessung) return { ...(await abrufen()), exporte: [] };
    return await mitTelemetrie(async ({ telemetrie, empfaenger }) => {
      const ergebnis = await abrufen();
      await telemetrie.spuele();
      return { ...ergebnis, exporte: empfaenger.empfangen };
    });
  } finally {
    stummgeschaltet.mock.restore();
    telephonie.telnyxApiKey = gespeicherterSchluessel;
  }
}

test("B5: die Kostenbelege des Anrufs sind mit und ohne Messung gleich und die Zuordnung bleibt synchron", async () => {
  const ohne = await belegeAbrufen({ mitMessung: false });
  const mit = await belegeAbrufen({ mitMessung: true });
  assert.equal(typeof mit.zugeordnet.then, "undefined");
  assert.equal(mit.zugeordnet.ok, true);
  assert.deepEqual(
    mit.zugeordnet.records.map((r) => [r.recordType, r.costMicroCents]),
    [
      ["sip-trunking", BELEG_MIKRO_CENT],
      ["call-control", 0],
    ],
  );
  assert.deepEqual(mit.zugeordnet, ohne.zugeordnet);
  assert.deepEqual(mit.pool, ohne.pool);
  assert.deepEqual(zaehlerPunkte(mit.exporte), []);
});

test("B8: ohne Telnyx-Schluessel geht keine Anfrage raus und der Export hat keinen Zaehler telnyx/fehler", async () => {
  const lauf = await belegeAbrufen({ mitMessung: true, ohneSchluessel: true });
  assert.deepEqual(lauf.pool, { ok: false, reason: "config_missing", requests: 0, pages: 0 });
  assert.deepEqual(telnyx.anfragen, []);
  assert.deepEqual(zaehlerPunkte(lauf.exporte).filter((p) => p.anbieter === "telnyx"), []);
});

async function bricheAb(url, kennung) {
  const beginn = performance.now();
  const res = await abrufMitFrist(`${url}/api/calls/${ANRUF_FUER(kennung)}/cancel`, { method: "POST" });
  const koerper = await res.json();
  return { koerper, dauerMs: performance.now() - beginn };
}

test("B13: eine haengende Messung haelt cancel_call nicht auf", async (t) => {
  zuruecksetzen();
  const ergebnis = await mitTelemetrie(async ({ telemetrie }) => {
    haengtBeimErfassen(telemetrie);
    return mitAnrufApp(t, keineAbrechnung, (url) => bricheAb(url, "b13"));
  });
  assert.equal(auflegeBefehle().length, 1);
  assert.match(auflegeBefehle()[0].pfad, /\/Calls\/CA_b13$/);
  assert.deepEqual(ergebnis.koerper, { status: "cancelled" });
  assert.ok(ergebnis.dauerMs < GRENZE_ABBRUCH_MS, `dauerte ${ergebnis.dauerMs} ms`);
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
  assert.ok(ergebnis.dauerMs < GRENZE_ABBRUCH_MS, `dauerte ${ergebnis.dauerMs} ms`);
  assert.deepEqual(abgerechnet, [ANRUF_FUER("b14")]);
  assert.equal((await store.leseCall(ANRUF_FUER("b14"))).status, "cancelled");
});

for (const { kennung, fall, antwort, ergebnis } of AUFLEGE_ANTWORTEN) {
  test(`8783: beantwortet Telnyx das Auflegen beim Abbrechen mit ${fall}, zaehlt der Aufruf als ${ergebnis}`, async (t) => {
    zuruecksetzen();
    telnyx.auflegen = antwort;
    const exporte = await mitTelemetrie(async ({ telemetrie, empfaenger }) => {
      const abbruch = await mitAnrufApp(t, keineAbrechnung, (url) => bricheAb(url, kennung));
      assert.deepEqual(abbruch.koerper, { status: "cancelled" });
      await telemetrie.spuele();
      return empfaenger.empfangen;
    });
    assert.deepEqual(telnyx.anfragen.map(({ pfad }) => pfad), [`/v2/calls/cc_${kennung}/actions/hangup`]);
    assert.deepEqual(
      zaehlerPunkte(exporte).filter(({ anbieter }) => anbieter === "telnyx"),
      [{ anbieter: "telnyx", vorgang: "anruf-beenden-callcontrol", ergebnis, wert: 1 }],
    );
  });
}
