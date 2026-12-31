import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

import { TELNYX_TEST_TENANT_NUMBER, postTelnyxIncoming, seedCall, seedState, seedWithTelnyxNumber } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { vorspannMandanten } from "../gemeinsam/vorspann-fahrzeug.js";
import { exporteAbJetzt, metrikenVon, startEmpfaenger } from "../gemeinsam/otlp-empfaenger.js";
import { MEHRERE_MANDANTEN_ENV, nummerAnKundenOhneRestminuten } from "../helpers/kunde-ohne-restminuten.js";
import { OTLP_MESSWERTE_TOKEN as TOKEN } from "../gemeinsam/erfundene-geheimnisse.js";

const HTTP_OK = 200;
const HTTP_FORBIDDEN = 403;
const HTTP_TOO_MANY = 429;
const START = { timeout: 120_000 };
const GRENZE = { timeout: 60_000 };
const GESTARTET = "hermes.call.started";
const ABGELEHNT = "hermes.call.denied";
const ERLAUBT = "+4930000000002";
const ANRUFER = "+4930000000003";
const SPERRLISTE = "+4990090012345";
const KUNDE = { ownerName: "Kunde" };
const BASIS_ENV = {
  ALLOWED_COUNTRY_CODES: "+49",
  FAKE_ORIGINATE: "true",
  ELEVENLABS_OUTBOUND_ENABLED: "false",
  PRECALL_BRIEFING_ENABLED: "false",
  METRIKEN_OTLP_TOKEN: TOKEN,
  METRIKEN_INTERVALL_MS: "50",
};

const aboAktiv = (tenants) => [{ text: "UPDATE tenant SET abo_zustand = 'aktiv' WHERE id = ANY($1)", werte: [tenants.map(({ id }) => id)] }];

async function rufeAn(srv, kunde, ziel) {
  const antwort = await abrufMitFrist(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...kunde.kopf },
    body: JSON.stringify({ to: ziel, objective: "Test", opening_sentence: "Es geht um Folgendes: Test." }),
  });
  return { status: antwort.status, body: await antwort.json() };
}

const merkmalVon = ({ attributes }) => attributes.map(({ key, value }) => `${key}=${value.stringValue}`).join(",");

const zaehlerIn = (export_, name) =>
  new Map(
    (export_ ? metrikenVon(export_) : [])
      .filter((metrik) => metrik.name === name && metrik.sum)
      .flatMap((metrik) => metrik.sum.dataPoints)
      .map((punkt) => [merkmalVon(punkt), Number(punkt.asInt ?? punkt.asDouble)]),
  );

function gestiegen(export_, vorher, name) {
  const alt = zaehlerIn(vorher, name);
  const zuwachs = [...zaehlerIn(export_, name)].map(([merkmal, wert]) => [merkmal, wert - (alt.get(merkmal) ?? 0)]);
  return Object.fromEntries(zuwachs.filter(([, mehr]) => mehr !== 0));
}

describe("Jeder Anrufstart wird gezählt", () => {
  const kunden = vorspannMandanten({ kennung: "messung", anzahl: 3, angaben: KUNDE });
  let empfaenger;
  let srv;

  before(async () => {
    empfaenger = await startEmpfaenger();
    srv = await starteHermesAufTestdatenbank({ seed: seedState(kunden.saat), vorStart: aboAktiv(kunden.saat.tenants), env: { ...BASIS_ENV, METRIKEN_OTLP_URL: empfaenger.url, ...kunden.env } });
  }, START);

  after(async () => {
    await srv?.stop();
    await empfaenger?.stop();
  });

  async function gezaehltBei(t, anruf) {
    const vorher = empfaenger.exporte.at(-1);
    await anruf();
    const nachDemAnruf = exporteAbJetzt(empfaenger);
    const nachher = await srv.warteBis(t, () => nachDemAnruf()[0], [empfaenger.ereignisse]);
    return { gestartet: gestiegen(nachher, vorher, GESTARTET), abgelehnt: gestiegen(nachher, vorher, ABGELEHNT) };
  }

  test("ein ausgehender Anruf zählt als gestartet, Richtung outbound", GRENZE, async (t) => {
    const gezaehlt = await gezaehltBei(t, async () => {
      const { status, body } = await rufeAn(srv, kunden.naechster(), ERLAUBT);
      assert.equal(status, HTTP_OK, JSON.stringify(body));
      assert.equal(body.deduplicated, false);
    });
    assert.deepEqual(gezaehlt, { gestartet: { "direction=outbound": 1 }, abgelehnt: {} });
  });

  test("ein eingehender Anruf zählt als gestartet, Richtung inbound", GRENZE, async (t) => {
    const gezaehlt = await gezaehltBei(t, async () => {
      const antwort = await postTelnyxIncoming(srv, { from: ANRUFER, to: kunden.naechster().e164 });
      assert.equal(antwort.status, HTTP_OK);
      assert.match(await antwort.text(), /<Dial/);
    });
    assert.deepEqual(gezaehlt, { gestartet: { "direction=inbound": 1 }, abgelehnt: {} });
  });

  test("ein Ziel auf der Sperrliste zählt als abgelehnt mit dem Grund denylist und nicht als gestartet", GRENZE, async (t) => {
    const gezaehlt = await gezaehltBei(t, async () => {
      const { status, body } = await rufeAn(srv, kunden.naechster(), SPERRLISTE);
      assert.equal(status, HTTP_FORBIDDEN);
      assert.equal(body.reason, "denylist");
    });
    assert.deepEqual(gezaehlt, { gestartet: {}, abgelehnt: { "grund=denylist": 1 } });
  });
});

const SDK_URL = pathToFileURL(createRequire(import.meta.url).resolve("@opentelemetry/sdk-metrics")).href;
const WERFENDER_METER = [
  `const { MeterProvider } = await import(${JSON.stringify(SDK_URL)});`,
  "const echt = MeterProvider.prototype.getMeter;",
  "MeterProvider.prototype.getMeter = function (...args) {",
  "  const meter = echt.apply(this, args);",
  "  const echterZaehler = meter.createCounter.bind(meter);",
  "  meter.createCounter = (name, ...a) => {",
  "    const zaehler = echterZaehler(name, ...a);",
  "    zaehler.add = () => { process.stdout.write(`[meter-sonde] ${name} wirft\\n`); throw new Error('meter kaputt'); };",
  "    return zaehler;",
  "  };",
  "  return meter;",
  "};",
].join("\n");
const SONDE_ENV = { NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(WERFENDER_METER)}` };

describe("Scheitert das Zählen, merken Kunden und Anrufer davon nichts", () => {
  const kunden = vorspannMandanten({ kennung: "messung_wirft", anzahl: 4, angaben: KUNDE });
  const [erlaubter, amStundenlimit, mitGesperrtemZiel, angerufener] = Array.from({ length: 4 }, () => kunden.naechster());
  let empfaenger;
  let srv;

  before(async () => {
    empfaenger = await startEmpfaenger();
    const { tenants, numbers, profiles } = kunden.saat;
    const ohneRestminuten = nummerAnKundenOhneRestminuten(seedWithTelnyxNumber(), TELNYX_TEST_TENANT_NUMBER);
    srv = await starteHermesAufTestdatenbank({
      seed: seedState({
        tenants: [...ohneRestminuten.tenants, ...tenants],
        numbers: [...ohneRestminuten.numbers, ...numbers],
        profiles: { ...profiles, [amStundenlimit.id]: { maxCallsPerHour: 1 } },
        calls: [seedCall({ id: "call_zuletzt", tenantId: amStundenlimit.id, status: "completed" })],
      }),
      vorStart: aboAktiv(tenants),
      env: { ...BASIS_ENV, ...MEHRERE_MANDANTEN_ENV, ...SONDE_ENV, METRIKEN_OTLP_URL: empfaenger.url, ...kunden.env },
    });
  }, START);

  after(async () => {
    await srv?.stop();
    await empfaenger?.stop();
  });

  const geworfen = (name) => srv.stdout.split(`[meter-sonde] ${name} wirft`).length - 1;

  async function zaehlerWirftBei(t, name, anruf) {
    const vorher = geworfen(name);
    await anruf();
    await srv.warteBis(t, () => geworfen(name) > vorher);
  }

  test("ein erlaubter Anruf startet und nennt seine Kennung", GRENZE, async (t) => {
    await zaehlerWirftBei(t, GESTARTET, async () => {
      const { status, body } = await rufeAn(srv, erlaubter, ERLAUBT);
      assert.equal(status, HTTP_OK, JSON.stringify(body));
      assert.equal(body.deduplicated, false);
      assert.match(body.callId, /^call_/);
    });
  });

  for (const { fall, kunde, ziel, erwartet } of [
    { fall: "am Stundenlimit bleibt die Ablehnung 429 stundenlimit", kunde: amStundenlimit, ziel: ERLAUBT, erwartet: { status: HTTP_TOO_MANY, grund: "stundenlimit" } },
    { fall: "bei einem Ziel auf der Sperrliste bleibt die Ablehnung 403 denylist", kunde: mitGesperrtemZiel, ziel: SPERRLISTE, erwartet: { status: HTTP_FORBIDDEN, grund: "denylist" } },
  ])
    test(fall, GRENZE, async (t) => {
      await zaehlerWirftBei(t, ABGELEHNT, async () => {
        const { status, body } = await rufeAn(srv, kunde, ziel);
        assert.deepEqual({ status, grund: body.reason }, erwartet);
      });
    });

  for (const { fall, zaehler, callSid, nummer, antwort } of [
    { fall: "ein eingehender Anruf wird verbunden", zaehler: GESTARTET, callSid: "CAverbunden", nummer: angerufener.e164, antwort: /<Dial/ },
    { fall: "ein eingehender Anruf bei einem Kunden ohne Restminuten hört die Absage und wird aufgelegt", zaehler: ABGELEHNT, callSid: "CAohneminuten", nummer: TELNYX_TEST_TENANT_NUMBER, antwort: /<Say.*<Hangup\/>/ },
  ])
    test(fall, GRENZE, async (t) => {
      await zaehlerWirftBei(t, zaehler, async () => {
        const verbindung = await postTelnyxIncoming(srv, { callSid, from: ANRUFER, to: nummer });
        assert.equal(verbindung.status, HTTP_OK);
        assert.match(await verbindung.text(), antwort);
      });
    });
});
