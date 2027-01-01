import { test, mock, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { operatorAuthPassThrough } from "../operator-route-app.js";

import { OTLP_MESSWERTE_TOKEN as TOKEN } from "../gemeinsam/erfundene-geheimnisse.js";
const BENUTZER = "123456";
const LANGSAME_ANTWORT_MS = 40;
const NANOSEKUNDEN_JE_MS = 1_000_000n;
const HTTP_OK = 200;
const HTTP_ZU_VIELE = 429;
const HTTP_FEHLER = 500;
const NUMMER_IM_FEHLERTEXT = "+494291234567";
const ZAEHLER = "hermes.anbieter.aufrufe";
const DAUER = "hermes.anbieter.dauer";
const ERWARTETE_GRENZEN = 8;

let vorgestellteNs = 0n;
let telnyxAntwort = { status: HTTP_OK, koerper: { data: [] }, verzoegerungMs: 0 };
const NACHFRAGE_OHNE_BESTELLUNG = { status: HTTP_OK, koerper: { data: [] } };
let nachfrageAntwort = NACHFRAGE_OHNE_BESTELLUNG;
const telnyxStub = http.createServer(async (req, res) => {
  req.resume();
  if (req.url.startsWith("/v2/number_orders?")) {
    res.writeHead(nachfrageAntwort.status, { "content-type": "application/json" });
    return res.end(JSON.stringify(nachfrageAntwort.koerper));
  }
  vorgestellteNs += BigInt(telnyxAntwort.verzoegerungMs) * NANOSEKUNDEN_JE_MS;
  res.writeHead(telnyxAntwort.status, { "content-type": "application/json" });
  res.end(JSON.stringify(telnyxAntwort.koerper));
});
await new Promise((bereit) => telnyxStub.listen(0, "127.0.0.1", bereit));
process.env.TELNYX_API_BASE = `http://127.0.0.1:${telnyxStub.address().port}`;
process.env.TELNYX_API_KEY = "KEYtest-anbieter-messung";

const { withFetch } = await import("../helpers.js");
const { withConfigNamespaces } = await import("../config-namespaces-helper.js");
const { makePgTestStore } = await import("../pg-helpers.js");
const { starteTelemetrie } = await import("../../src/utils/telemetrie.ts");
const { makeOnboardRoutes } = await import("../../src/kundenkonto/eingang.ts");
const { mandantZuAnmeldungIn } = await import("../helpers/mandant-zu-anmeldung.js");
const { kaufAn } = await import("../nummern/kauf-hilfen.js");
const { voiceControl, messaging, numberProvisioning, preisliste } = await import("../../src/telephony/registry.ts");

after(() => new Promise((fertig) => telnyxStub.close(fertig)));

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
const SUCHE = "nummern-suchen";
const suchPunkte = (exporte) => zaehlerPunkte(exporte).filter((punkt) => punkt.vorgang === SUCHE);
const NACHFRAGE = "bestellungen-nachfragen";
const dauerPunkte = (exporte) =>
  metrikenVon(exporte, DAUER).flatMap((m) =>
    m.histogram.dataPoints.map((p) => ({ attribute: attribute(p), anzahl: Number(p.count), summe: p.sum })),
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

function einrichtungOhneHold(store) {
  const lauf = Promise.withResolvers();
  const provisioning = {
    queueProvisioning: async () => ({ ok: true, wert: { jobId: "job_messung" } }),
    runProvisioningDrainExclusive: async () => {
      const nummer = (await store.nummernbildVon("t_messung")).numbers.find((n) => n.tenantId === "t_messung");
      const zustandVorDemKauf = nummer?.status;
      const optionen = { countryCode: "US", holdAmountCents: 0, currency: "EUR" };
      await kaufAn(store)({ numberId: nummer?.id, tenantId: nummer?.tenantId }, { provisioner: numberProvisioning(), opts: optionen }).catch(() => {});
      lauf.resolve(zustandVorDemKauf);
    },
  };
  return { provisioning, bereit: lauf.promise };
}

async function einrichtungStarten() {
  const { store } = await makePgTestStore();
  const { provisioning, bereit } = einrichtungOhneHold(store);
  const app = express();
  app.use(express.json());
  app.use(
    makeOnboardRoutes({
      store,
      mandantZuAnmeldung: mandantZuAnmeldungIn(store),
      config: withConfigNamespaces({
        maxNumbersPerTenant: 1,
        provisioningEnabled: true,
        provisioningCountry: "DE",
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
    const res = await abrufMitFrist(`http://127.0.0.1:${server.address().port}/api/onboard`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tenantId: "t_messung" }),
    });
    assert.equal(res.status, HTTP_OK);
    assert.equal(await bereit, "provisioning", "die angeforderte Nummer ist vor dem Kauf im Zustand provisioning");
  } finally {
    await new Promise((r) => server.close(r));
  }
}

async function exportNach(antwort, aufruf) {
  telnyxAntwort = { verzoegerungMs: 0, ...antwort };
  return mitTelemetrie(async ({ telemetrie, empfaenger }) => {
    await aufruf();
    await telemetrie.spuele();
    return empfaenger.empfangen;
  });
}

const exportNachFehlschlag = (antwort, aufruf) => exportNach(antwort, () => assert.rejects(aufruf));

const sucheUS = () => numberProvisioning("telnyx").searchNumbers({ countryCode: "US" });

const exportDerEinrichtung = () => exportNach(SUCHE_OK, einrichtungStarten);

const SUCHE_OK = { status: HTTP_OK, koerper: { data: [] } };
const SUCHE_429 = { status: HTTP_ZU_VIELE, koerper: { errors: [{ code: "99999", title: "Rate limit" }] } };

test("S1: eine erfolgreiche Nummernsuche zaehlt telnyx/nummern-suchen/ok genau einmal", async () => {
  const exporte = await exportDerEinrichtung();
  assert.deepEqual(suchPunkte(exporte), [
    { anbieter: "telnyx", vorgang: "nummern-suchen", ergebnis: "ok", wert: 1 },
  ]);
});

test("S1: scheitert die Nachfrage nach Bestellungen mit 500, zaehlt sie als fehler und es wird nicht gesucht", async () => {
  nachfrageAntwort = { status: HTTP_FEHLER, koerper: { errors: [{ code: "20000", title: "Stoerung" }] } };
  let exporte;
  try {
    exporte = await exportDerEinrichtung();
  } finally {
    nachfrageAntwort = NACHFRAGE_OHNE_BESTELLUNG;
  }
  assert.deepEqual(
    zaehlerPunkte(exporte),
    [{ anbieter: "telnyx", vorgang: NACHFRAGE, ergebnis: "fehler", wert: 1 }],
    "die gescheiterte Nachfrage wird als fehler gemessen",
  );
});

for (const [vorgang, aufruf] of [
  ["nummern-suchen", sucheUS],
  ["sms-senden", () => messaging("telnyx").sendSms({ from: "+1", to: "+2", body: "x" })],
  ["preisliste-abfragen", () => preisliste("telnyx").preislisteLink()],
]) {
  test(`Drosselt Telnyx ${vorgang} mit 429, sieht der Betreiber den Aufruf als 429 und nicht als fehler`, async () => {
    assert.deepEqual(zaehlerPunkte(await exportNachFehlschlag(SUCHE_429, aufruf)), [{ anbieter: "telnyx", vorgang, ergebnis: "429", wert: 1 }]);
  });
}

test("S8: ein 500 mit '429' im Fehlertext zaehlt als fehler, nicht als 429, und die Nummer steht nirgends im Export", async () => {
  const text = `Number ${NUMMER_IM_FEHLERTEXT} not available, code 429`;
  const exporte = await exportNachFehlschlag({ status: HTTP_FEHLER, koerper: { errors: [{ code: "20000", title: text }] } }, sucheUS);
  assert.deepEqual(zaehlerPunkte(exporte), [{ anbieter: "telnyx", vorgang: "nummern-suchen", ergebnis: "fehler", wert: 1 }]);
  assert.ok(!JSON.stringify(exporte).includes(NUMMER_IM_FEHLERTEXT));
});

test("S6: die Dauer einer langsamen Antwort steht im Histogramm nach anbieter und vorgang", async () => {
  const angehaltenNs = process.hrtime.bigint();
  const uhr = mock.method(process.hrtime, "bigint", () => angehaltenNs + vorgestellteNs);
  let exporte;
  try {
    exporte = await exportNach({ ...SUCHE_OK, verzoegerungMs: LANGSAME_ANTWORT_MS }, sucheUS);
  } finally {
    uhr.mock.restore();
  }
  const [dauerMetrik] = metrikenVon(exporte, DAUER);
  assert.equal(dauerMetrik.unit, "ms");
  const [erstesPunkt] = dauerMetrik.histogram.dataPoints;
  assert.equal(erstesPunkt.explicitBounds.length, ERWARTETE_GRENZEN);
  assert.deepEqual(dauerPunkte(exporte), [
    { attribute: { anbieter: "telnyx", vorgang: "nummern-suchen" }, anzahl: 1, summe: LANGSAME_ANTWORT_MS },
  ]);
});

const VORGAENGE = [
  ["anruf-waehlen", () => voiceControl("telnyx").dialCallControl({ to: "+12025550100", from: "+12025550101" })],
  ["anruf-beenden", () => voiceControl("telnyx").endCall("CAx")],
  ["anruf-beenden-callcontrol", () => voiceControl("telnyx").endCallViaCallControl("ccx")],
  ["leitung-abfragen", () => voiceControl("telnyx").leitungsstand("ccx")],
  ["leitung-abfragen-texml", () => voiceControl("telnyx").texmlStand("CAx")],
  ["anruf-umleiten", () => voiceControl("telnyx").redirectCall("CAx", "https://example.test/x")],
  ["sms-senden", () => messaging("telnyx").sendSms({ from: "+1", to: "+2", body: "x" })],
  ["nummern-suchen", () => numberProvisioning("telnyx").searchNumbers({ countryCode: "US" })],
  ["nummer-kaufen", () => numberProvisioning("telnyx").orderNumber({ e164: "+12025550100" })],
  ["bestellungen-nachfragen", () => numberProvisioning("telnyx").bestellungenZurReferenz("hermes-num_x")],
  ["nummer-freigeben", () => numberProvisioning("telnyx").releaseNumber("pn_x")],
  ["preisliste-abfragen", () => preisliste("telnyx").preislisteLink()],
];

test("R3: jede gemessene Telnyx-Methode zaehlt unter ihrem festen Vorgangsnamen", async () => {
  telnyxAntwort = { verzoegerungMs: 0, ...SUCHE_OK };
  const exporte = await mitTelemetrie(async ({ telemetrie, empfaenger }) => {
    for (const [, aufruf] of VORGAENGE) await Promise.resolve(aufruf()).catch(() => {});
    await telemetrie.spuele();
    return empfaenger.empfangen;
  });
  const gezaehlt = zaehlerPunkte(exporte).map((p) => p.vorgang).sort();
  assert.deepEqual(gezaehlt, VORGAENGE.map(([name]) => name).sort());
  for (const punkt of zaehlerPunkte(exporte)) assert.equal(punkt.anbieter, "telnyx");
});

test("Scheitert das Erfassen, liefert das Waehlen trotzdem die Kennung der Leitung", async () => {
  telnyxAntwort = { verzoegerungMs: 0, status: HTTP_OK, koerper: { data: { call_control_id: "cc_gewaehlt" } } };
  await mitTelemetrie(async ({ telemetrie }) => {
    mock.method(telemetrie, "messeAnbieter", () => {
      throw new Error("Erfassen kaputt");
    });
    const warnung = mock.method(console, "warn", () => {});
    try {
      const gewaehlt = await voiceControl("telnyx").dialCallControl({ to: "+12025550100", from: "+12025550101" });
      assert.deepEqual(gewaehlt, { callControlId: "cc_gewaehlt" });
    } finally {
      warnung.mock.restore();
    }
  });
});

test("Rueckgabe und Fehler: die Huelle gibt dieselbe Antwort und denselben Fehlerwert weiter", async () => {
  telnyxAntwort = { verzoegerungMs: 0, status: HTTP_OK, koerper: { data: [{ phone_number: "+12025550100" }] } };
  const treffer = await numberProvisioning("telnyx").searchNumbers({ countryCode: "US" });
  assert.deepEqual(treffer, [{ e164: "+12025550100" }]);
  telnyxAntwort = { verzoegerungMs: 0, ...SUCHE_429 };
  const fehler = await numberProvisioning("telnyx")
    .searchNumbers({ countryCode: "US" })
    .catch((err) => err);
  assert.equal(fehler.providerStatus, HTTP_ZU_VIELE);
  assert.match(fehler.message, /^Telnyx searchNumbers fehlgeschlagen: HTTP 429/);
});

async function mitFetchFehler(wert, aufruf) {
  return mitTelemetrie(async ({ telemetrie, empfaenger }) => {
    const geworfen = await withFetch(() => Promise.reject(wert), () =>
      aufruf().then(
        () => "kein Fehler",
        (fehler) => fehler,
      ),
    );
    await telemetrie.spuele();
    return { geworfen, exporte: empfaenger.empfangen };
  });
}

test("Zeitueberschreitung: ein TimeoutError der Anfrage zaehlt als zeitueberschreitung und wird unveraendert weitergeworfen", async () => {
  const frist = new DOMException("Frist", "TimeoutError");
  const { geworfen, exporte } = await mitFetchFehler(frist, sucheUS);
  assert.equal(geworfen, frist);
  assert.deepEqual(zaehlerPunkte(exporte), [
    { anbieter: "telnyx", vorgang: "nummern-suchen", ergebnis: "zeitueberschreitung", wert: 1 },
  ]);
});

test("Ein Fehler ohne Name TimeoutError und ohne Status zaehlt als fehler", async () => {
  const abbruch = new DOMException("Abbruch", "AbortError");
  const { geworfen, exporte } = await mitFetchFehler(abbruch, sucheUS);
  assert.equal(geworfen, abbruch);
  assert.deepEqual(zaehlerPunkte(exporte), [
    { anbieter: "telnyx", vorgang: "nummern-suchen", ergebnis: "fehler", wert: 1 },
  ]);
});

test("Ein Fehlerwert ohne Eigenschaften wird unveraendert weitergeworfen und als fehler gezaehlt", async () => {
  const { geworfen, exporte } = await mitFetchFehler(null, sucheUS);
  assert.equal(geworfen, null);
  assert.deepEqual(zaehlerPunkte(exporte), [
    { anbieter: "telnyx", vorgang: "nummern-suchen", ergebnis: "fehler", wert: 1 },
  ]);
});

const waehle = () => voiceControl("telnyx").dialCallControl({ to: "+12025550100", from: "+12025550101" });
const telnyxLehntAb = (status) => () => exportNachFehlschlag({ status, koerper: { errors: [{ code: "10000", title: "abgelehnt" }] } }, waehle);
const anfrageScheitert = (fehler) => async () => (await mitFetchFehler(fehler, waehle)).exporte;

for (const { fall, scheitere, ergebnis } of [
  { fall: "lehnt Telnyx mit 429 ab", scheitere: telnyxLehntAb(429), ergebnis: "429" },
  { fall: "lehnt Telnyx mit 503 ab", scheitere: telnyxLehntAb(503), ergebnis: "fehler" },
  { fall: "bricht Telnyx die Verbindung ab", scheitere: anfrageScheitert(new TypeError("fetch failed")), ergebnis: "fehler" },
  { fall: "antwortet Telnyx nicht rechtzeitig", scheitere: anfrageScheitert(new DOMException("Frist", "TimeoutError")), ergebnis: "zeitueberschreitung" },
])
  test(`Waehlen gescheitert: ${fall}, meldet Hermes genau einen Versuch mit dem Ergebnis ${ergebnis}`, async () => {
    assert.deepEqual(zaehlerPunkte(await scheitere()), [{ anbieter: "telnyx", vorgang: "anruf-waehlen", ergebnis, wert: 1 }]);
  });

test("Drosselcode: beim Nummernkauf zaehlt 429 mit Telnyx-Code 10011 (ohne Status am Fehler) als 429, ohne den Code als fehler", async () => {
  const kaufen = () => numberProvisioning("telnyx").orderNumber({ e164: "+12025550100", customerReference: "hermes-num_x" });
  const mitCode = await exportNachFehlschlag({ status: HTTP_ZU_VIELE, koerper: { errors: [{ code: "10011", title: "Rate limit" }] } }, kaufen);
  assert.deepEqual(zaehlerPunkte(mitCode), [
    { anbieter: "telnyx", vorgang: "nummer-kaufen", ergebnis: "429", wert: 1 },
  ]);
  const ohneCode = await exportNachFehlschlag({ status: HTTP_ZU_VIELE, koerper: { errors: [{ code: "99999", title: "Rate limit" }] } }, kaufen);
  assert.deepEqual(zaehlerPunkte(ohneCode), [
    { anbieter: "telnyx", vorgang: "nummer-kaufen", ergebnis: "fehler", wert: 1 },
  ]);
});
