import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";

import { makeTelnyxSigner, placeCall, postTelnyxIncoming, seedState, stdioServerTransport } from "../helpers.js";
import { starteJsonAttrappe } from "../anrufe/attrappen-server.js";
import { abrufMitFrist } from "./antwortfrist.mjs";
import { kundenJeFall } from "./auftrag-am-anruf-eingang.js";
import { STATUSFELDER } from "../helpers/statusfelder.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufTestdatenbank } from "../pg-helpers.js";

const GRENZE = { timeout: 120_000 };
const KUNDEN_ANZAHL = 6;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const KENNUNG_HEADER = "x-request-id";
const FREMDE_KENNUNG = "von-aussen-1234567890";
const MIT_KENNUNG_IN_LOGS = Object.freeze({ LOG_REQUEST_ID: "true" });
const HTTP_FORBIDDEN = 403;
const ANRUFE_SQL = "SELECT id FROM call";
const ANTWORTZEILE = /^.*\[voice-antwort\] weg=\/voice\/incoming ms=\d+ status=\d+ ende=beendet$/m;
const WARNUNG_OHNE_ANBIETER = /\[voice-signature\] ungueltige Inbound-Signatur.*provider=unknown\)$/m;
const UNBEKANNTE_NUMMERN = Object.freeze({ alleZeilen: "+491709876542", maskierung: "+491709876543" });

const kunden = kundenJeFall("kennung", KUNDEN_ANZAHL);
const nummerDesNaechstenKunden = () => {
  const { id } = kunden.naechster();
  const nummer = kunden.saat.numbers.find(({ tenantId }) => tenantId === id);
  return nummer.e164;
};
const kundenIds = kunden.saat.tenants.map(({ id }) => id);
const MIT_KUNDEN = Object.freeze({
  seed: seedState(kunden.saat),
  vorStart: [{ text: "UPDATE tenant SET abo_zustand = 'aktiv' WHERE id = ANY($1)", werte: [kundenIds] }],
});

async function ladeKonfigurationMit(wert, lade) {
  const gemerkt = process.env.LOG_REQUEST_ID;
  try {
    if (wert === undefined) delete process.env.LOG_REQUEST_ID;
    else process.env.LOG_REQUEST_ID = wert;
    return await lade();
  } finally {
    if (gemerkt === undefined) delete process.env.LOG_REQUEST_ID;
    else process.env.LOG_REQUEST_ID = gemerkt;
  }
}

function einHermes(optionen) {
  const umgebung = { stdout: "", stderr: "" };
  before(async () => {
    umgebung.srv = await starteHermesAufTestdatenbank(optionen);
    const { child } = umgebung.srv;
    for (const strom of ["stdout", "stderr"]) child[strom].on("data", (stueck) => (umgebung[strom] += stueck.toString()));
  }, GRENZE);
  after(() => umgebung.srv?.stop(), GRENZE);
  return umgebung;
}

let anrufZaehler = 0;

async function rufeAn(t, { srv }, to = nummerDesNaechstenKunden()) {
  const logBeginn = srv.stdout.length;
  const antwort = await postTelnyxIncoming(srv, { callSid: `CAkennung${(anrufZaehler += 1)}`, to });
  const kennung = antwort.headers.get(KENNUNG_HEADER);
  assert.match(kennung, UUID);
  const log = () => srv.stdout.slice(logBeginn);
  await srv.warteBis(t, () => ANTWORTZEILE.test(log()));
  return { kennung, log: log(), antwortzeile: log().match(ANTWORTZEILE)[0] };
}

describe("ohne Schalter", () => {
  const umgebung = einHermes(MIT_KUNDEN);

  test("Anfrage-ID: jede Antwort traegt X-Request-Id, zwei Anfragen haben zwei verschiedene", GRENZE, async () => {
    const erste = await abrufMitFrist(`${umgebung.srv.localUrl}/healthz`);
    const zweite = await abrufMitFrist(`${umgebung.srv.localUrl}/healthz`);
    assert.match(erste.headers.get(KENNUNG_HEADER), UUID);
    assert.match(zweite.headers.get(KENNUNG_HEADER), UUID);
    assert.notEqual(erste.headers.get(KENNUNG_HEADER), zweite.headers.get(KENNUNG_HEADER));
  });

  test("Anfrage-ID: auch eine Antwort auf einen unbekannten Pfad traegt sie", GRENZE, async () => {
    const antwort = await abrufMitFrist(`${umgebung.srv.localUrl}/gibt-es-nicht`);
    assert.equal(antwort.status, 404);
    assert.match(antwort.headers.get(KENNUNG_HEADER), UUID);
  });

  test("Anfrage-ID: eine vom Aufrufer mitgeschickte X-Request-Id wird nicht uebernommen", GRENZE, async () => {
    const antwort = await abrufMitFrist(`${umgebung.srv.localUrl}/healthz`, { headers: { [KENNUNG_HEADER]: FREMDE_KENNUNG } });
    assert.notEqual(antwort.headers.get(KENNUNG_HEADER), FREMDE_KENNUNG);
    assert.match(antwort.headers.get(KENNUNG_HEADER), UUID);
  });

  test("Anfrage-ID: ohne Schalter bleiben alle Logzeilen unveraendert", GRENZE, async (t) => {
    const { antwortzeile } = await rufeAn(t, umgebung);
    assert.ok(antwortzeile.startsWith("[voice-antwort] "), antwortzeile);
    assert.ok(!umgebung.srv.stdout.includes("rid="));
  });
});

describe("mit Schalter", () => {
  const umgebung = einHermes({ ...MIT_KUNDEN, env: MIT_KENNUNG_IN_LOGS });

  test("Anfrage-ID: mit Schalter steht dieselbe ID vor der Antwortzeile des Webhooks", GRENZE, async (t) => {
    const { kennung, antwortzeile } = await rufeAn(t, umgebung);
    assert.ok(antwortzeile.startsWith(`rid=${kennung} [voice-antwort] `), antwortzeile);
  });

  test("Anfrage-ID: mit Schalter tragen alle Logzeilen derselben Anfrage dieselbe ID", GRENZE, async (t) => {
    const { kennung, log } = await rufeAn(t, umgebung, UNBEKANNTE_NUMMERN.alleZeilen);
    const zeilen = log.split("\n").filter((zeile) => /\[audit\] inbound_unrouted|\[voice-antwort\]/.test(zeile));
    assert.equal(zeilen.length, 2, log);
    for (const zeile of zeilen) assert.ok(zeile.startsWith(`rid=${kennung} `), zeile);
  });

  test("Anfrage-ID: mit Schalter tragen Logzeilen waehrend der Anfrage die ID, die Startzeilen nicht", GRENZE, async (t) => {
    const { kennung, antwortzeile } = await rufeAn(t, umgebung);
    assert.ok(antwortzeile.startsWith(`rid=${kennung} `), antwortzeile);
    const { srv } = umgebung;
    const startZeilen = srv.stdout.split("\n").filter((zeile) => zeile.includes("laeuft auf http"));
    assert.equal(startZeilen.length, 1);
    assert.ok(!startZeilen[0].startsWith("rid="));
  });

  test("Anfrage-ID: mit Schalter traegt auch die normale stdout-Ausgabe waehrend einer Anfrage die ID", GRENZE, async (t) => {
    const { kennung } = await rufeAn(t, umgebung);
    assert.match(umgebung.stdout, new RegExp(`^rid=${kennung} \\[voice-antwort\\] weg=/voice/incoming`, "m"));
  });

  test("[NIE1] mit Schalter bleibt eine Nummer in einer Logzeile waehrend der Anfrage maskiert", GRENZE, async (t) => {
    const { kennung } = await rufeAn(t, umgebung, UNBEKANNTE_NUMMERN.maskierung);
    assert.ok(!umgebung.stdout.includes(UNBEKANNTE_NUMMERN.maskierung), `die Zielnummer steht unmaskiert auf stdout:\n${umgebung.stdout}`);
    assert.match(umgebung.stdout, new RegExp(`^rid=${kennung} \\[audit\\] inbound_unrouted ip=\\S+ to=\\*{3}6543#[0-9a-f]{6}$`, "m"));
  });
});

describe("mit Schalter, Messzeilen und Landessperre", () => {
  const umgebung = einHermes({
    env: { ...MIT_KENNUNG_IN_LOGS, METRICS_ENABLED: "true", ALLOWED_COUNTRY_CODES: "+49" },
    seed: seedState({
      tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active", firstName: "Jonas", ownerName: "Jonas Beispiel", country: "DE" }],
    }),
  });

  test("Anfrage-ID: maschinenlesbare [metrics]-Zeilen bleiben auch mit Schalter unveraendert", GRENZE, async (t) => {
    const { srv } = umgebung;
    const antwort = await placeCall(srv, "+12025550143");
    assert.equal(antwort.status, HTTP_FORBIDDEN);
    await srv.warteBis(t, () => /\[metrics\] call_denied \{.*\}$/m.test(srv.stdout));
    const messzeilen = srv.stdout.split("\n").filter((zeile) => zeile.includes("[metrics]"));
    for (const zeile of messzeilen) assert.ok(zeile.startsWith("[metrics] "), zeile);
  });
});

describe("mit Schalter und Signaturpruefung", () => {
  const umgebung = einHermes({
    ...MIT_KUNDEN,
    env: { ...MIT_KENNUNG_IN_LOGS, SKIP_TWILIO_SIGNATURE_CHECK: "false", TELNYX_PUBLIC_KEY: makeTelnyxSigner().publicKeyBase64 },
  });

  test("[NIE3] mit Schalter weist der Webhook einen unsignierten Anruf weiter ab und legt keinen Anruf an", GRENZE, async () => {
    const antwort = await postTelnyxIncoming(umgebung.srv, { callSid: "CAunsigniert", to: nummerDesNaechstenKunden() });
    assert.equal(antwort.status, HTTP_FORBIDDEN);
    assert.deepEqual((await umgebung.srv.sql(ANRUFE_SQL)).rows, []);
  });

  test("Anfrage-ID: mit Schalter beginnt eine stderr-Zeile waehrend der Anfrage mit rid=<ID> und Leerzeichen", GRENZE, async (t) => {
    const { srv } = umgebung;
    const antwort = await abrufMitFrist(`${srv.localUrl}/voice/incoming`, { method: "POST" });
    assert.equal(antwort.status, HTTP_FORBIDDEN);
    const kennung = antwort.headers.get(KENNUNG_HEADER);
    assert.match(kennung, UUID);
    await srv.warteBis(t, () => WARNUNG_OHNE_ANBIETER.test(srv.stdout));
    const zeilen = umgebung.stderr.split("\n").filter((zeile) => WARNUNG_OHNE_ANBIETER.test(zeile));
    assert.equal(zeilen.length, 1, `stderr:\n${umgebung.stderr}`);
    assert.ok(zeilen[0].startsWith(`rid=${kennung} `), `stderr-Zeile ohne rid=${kennung} am Anfang:\n${umgebung.stderr}`);
  });
});

test("Anfrage-ID: LOG_REQUEST_ID ungesetzt ist aus, ohne dass der Start verweigert wird", async () => {
  const frisch = await ladeKonfigurationMit(undefined, () => import("../../src/config.ts?anfrage-kennung-ungesetzt"));
  assert.strictEqual(frisch.config.metrics.logRequestId, false);
  assert.ok(!frisch.configFatalErrors().some((befund) => befund.includes("LOG_REQUEST_ID")));
});

test("Anfrage-ID: LOG_REQUEST_ID=true schaltet die ID in den Logzeilen an", async () => {
  const frisch = await ladeKonfigurationMit("true", () => import("../../src/config.ts?anfrage-kennung-an"));
  assert.strictEqual(frisch.config.metrics.logRequestId, true);
});

test("Anfrage-ID: ein ungueltiger LOG_REQUEST_ID-Wert bleibt aus und wird beim Start benannt", async () => {
  const frisch = await ladeKonfigurationMit("vielleicht", () => import("../../src/config.ts?anfrage-kennung-ungueltig"));
  assert.strictEqual(frisch.config.metrics.logRequestId, false);
  assert.ok(frisch.configFatalErrors().some((befund) => befund.includes("LOG_REQUEST_ID")));
});

const NUMMER_IM_WERKZEUG = "+491511234567";

test("[NIE2] mit Schalter liefert der stdio-MCP-Einstieg die Werkzeugantwort auf stdout unmaskiert", GRENZE, async () => {
  const koerper = { agent: { number: NUMMER_IM_WERKZEUG, owner: "Jonas" }, usage: { calls: 1 }, settings: {}, ...STATUSFELDER };
  const gateway = await starteJsonAttrappe(koerper);
  try {
    const { transport, stderr } = stdioServerTransport({ ...MIT_KENNUNG_IN_LOGS, GATEWAY_URL: gateway.url });
    const client = new Client({ name: "anfrage-kennung-stdio", version: "0.0.0" });
    try {
      await client.connect(transport);
      const ergebnis = await client.callTool({ name: "get_agent_status", arguments: { language: "en" } });
      assert.equal(ergebnis.structuredContent?.number, NUMMER_IM_WERKZEUG, `stderr: ${stderr.text}`);
    } finally {
      await client.close();
    }
  } finally {
    await gateway.close();
  }
});
