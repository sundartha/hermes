import assert from "node:assert/strict";
import http from "node:http";
import { before, test } from "node:test";
import { planProfileFor } from "../../src/begriffe/plans.ts";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import {
  readToolResult,
  seedState,
  startIdp,
  toolCall,
  EL_OUTBOUND_BOOT_ENV,
} from "../helpers.js";
import { abrufMitFrist, mitAntwortfrist } from "./antwortfrist.mjs";
import { OTLP_MESSWERTE_TOKEN } from "./erfundene-geheimnisse.js";
import { haengendeAnfrage } from "./haengende-anfrage.mjs";
import { metrikenVon, startEmpfaenger } from "./otlp-empfaenger.js";
import { starteErfolgreicheAttrappe } from "./vorspann-fahrzeug.js";
import { kontingentSaat } from "./kontingent-saat.js";

const STATUS_OK = 200;
const STATUS_NICHT_VERFUEGBAR = 503;
const GESAMTFRIST_MS = 10000;
const ZEITGRENZE_MS = 120_000;
const FREMDE_ADRESSE = { "x-forwarded-for": "203.0.113.7" };
const LOG_SIGNAL = /\[shutdown\] Signal SIGTERM/;
const TENANT = "t_stopp";
const SUBJEKT = "sub-stopp";
const EIGENE_NUMMER = "+4915110000081";
const ZIEL_NUMMER = "+4915112340097";

const seed = () =>
  seedState({
    tenants: [
      { id: TENANT, idpSubject: SUBJEKT, status: "active", ownerName: "Stopp Kunde", kycLevel: "card", ...kontingentSaat() },
    ],
    profiles: { [TENANT]: planProfileFor("business") },
    numbers: [
      {
        id: "num_stopp",
        e164: EIGENE_NUMMER,
        tenantId: TENANT,
        provider: "telnyx",
        status: "active",
        providerNumberId: null,
        providerAgentPhoneNumberId: "phnum_h2t1_1",
      },
    ],
  });

function warteAufEnde(srv) {
  return new Promise((fertig) => srv.child.once("close", fertig));
}

const GRENZE = Object.freeze({ timeout: ZEITGRENZE_MS });
const vonAussen = (srv, pfad, anfrage = {}) =>
  abrufMitFrist(`${srv.localUrl}${pfad}`, { ...anfrage, headers: { ...FREMDE_ADRESSE, ...anfrage.headers } });
const antwortVon = async (antwort) => ({ status: antwort.status, kopf: antwort.headers, text: await antwort.text() });

async function herunterfahrenMitOffenerAnfrage(t, srv, waehrenddessen) {
  const offen = haengendeAnfrage(srv);
  await abrufMitFrist(`${srv.localUrl}/healthz`);
  const ende = warteAufEnde(srv);
  srv.child.kill("SIGTERM");
  await srv.warteBis(t, () => LOG_SIGNAL.test(srv.stdout));
  try {
    return { ...(await waehrenddessen()), ende };
  } finally {
    offen.vervollstaendige();
    await offen.ausgang;
  }
}

const gemesseneAntworten = (export_) =>
  metrikenVon(export_)
    .filter((metrik) => metrik.name === "hermes.http.server.duration")
    .flatMap((metrik) => metrik.histogram.dataPoints)
    .map(({ attributes, count }) => ({
      ...Object.fromEntries(attributes.map((a) => [a.key, a.value.stringValue])),
      anzahl: Number(count),
    }));
const zaehltDreiErfolge = (antworten) =>
  antworten.some((a) => a.route === "/healthz" && a.status_class === "2xx" && a.anzahl === 3);

const aufgelaufeneMesswerteBisZumLetztenAufruf = (t, srv, empfaenger) =>
  srv.warteBis(t, () => empfaenger.exporte.map(gemesseneAntworten).find(zaehltDreiErfolge), [empfaenger.ereignisse]);

let vorher;
let nachher;
before(async (t) => {
  const empfaenger = await startEmpfaenger();
  t.after(() => empfaenger.stop());
  const srv = await starteHermesAufTestdatenbank({
    env: {
      SHUTDOWN_DRAIN_TIMEOUT_MS: String(GESAMTFRIST_MS),
      METRIKEN_OTLP_URL: empfaenger.url,
      METRIKEN_OTLP_BENUTZER: "123456",
      METRIKEN_OTLP_TOKEN: OTLP_MESSWERTE_TOKEN,
      METRIKEN_INTERVALL_MS: "50",
    },
  });
  t.after(() => {
    if (srv.child.exitCode === null) srv.child.kill("SIGKILL");
  });
  vorher = await antwortVon(await vonAussen(srv, "/healthz"));
  nachher = await herunterfahrenMitOffenerAnfrage(t, srv, async () => ({
    aussen: await antwortVon(await vonAussen(srv, "/healthz")),
    mcp: await antwortVon(
      await vonAussen(srv, "/mcp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(toolCall("place_call", {})),
      }),
    ),
    intern: await antwortVon(await abrufMitFrist(`${srv.localUrl}/healthz`)),
    gemessen: await aufgelaufeneMesswerteBisZumLetztenAufruf(t, srv, empfaenger),
  }));
}, GRENZE);

test("SG-26 Anfrage mit Weiterleitungs-Kopfzeile bekommt nach SIGTERM 503 mit Retry-After und Connection: close, und der Prozess endet mit Exit 0", GRENZE, async () => {
  assert.equal(vorher.status, STATUS_OK, "vor dem Signal wirkt die Weiche nicht");
  const { status, kopf, text } = nachher.aussen;
  assert.equal(status, STATUS_NICHT_VERFUEGBAR);
  assert.equal(kopf.get("retry-after"), "5");
  assert.equal(kopf.get("connection"), "close");
  assert.equal(text, "");
  assert.equal(await nachher.ende, 0);
});

test("nach SIGTERM darf niemand die Abweisung mit 503 zwischenspeichern, und sie traegt die Sicherheits-Kopfzeilen", GRENZE, () => {
  const { status, kopf } = nachher.aussen;
  assert.equal(status, STATUS_NICHT_VERFUEGBAR);
  assert.equal(kopf.get("cache-control"), "no-store");
  assert.equal(kopf.get("x-content-type-options"), "nosniff");
  assert.equal(kopf.get("x-frame-options"), "DENY");
});

test("nach SIGTERM bekommt POST /mcp von aussen 503 und keine Anmeldeaufforderung", GRENZE, () => {
  assert.equal(nachher.mcp.status, STATUS_NICHT_VERFUEGBAR);
  assert.equal(nachher.mcp.kopf.get("www-authenticate"), null);
});

test("nach SIGTERM stehen die Abweisungen mit 503 nicht in den Messwerten, nur die drei beantworteten Aufrufe von /healthz", GRENZE, () => {
  assert.equal(nachher.aussen.status, STATUS_NICHT_VERFUEGBAR);
  assert.equal(nachher.mcp.status, STATUS_NICHT_VERFUEGBAR);
  assert.deepEqual(nachher.gemessen, [{ route: "/healthz", method: "GET", status_class: "2xx", anzahl: 3 }]);
});

test("nach SIGTERM beantwortet GET /healthz ueber Loopback ohne Weiterleitungs-Kopfzeile weiter mit 200", GRENZE, () => {
  assert.equal(nachher.intern.status, STATUS_OK);
});

function sendeAufrufMitSpaeteremRumpf(srv, token, rumpf) {
  const anfrage = mitAntwortfrist(
    http.request(`${srv.localUrl}/mcp`, {
      method: "POST",
      agent: false,
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${token}`,
        "content-length": String(Buffer.byteLength(rumpf)),
      },
    }),
  );
  const antwort = new Promise((fertig, scheitert) => {
    anfrage.on("error", scheitert);
    anfrage.on("response", (res) => {
      const stuecke = [];
      res.on("data", (stueck) => stuecke.push(stueck));
      res.on("end", () => fertig(Buffer.concat(stuecke).toString("utf8")));
    });
  });
  anfrage.flushHeaders();
  return { antwort, sendeRumpf: () => anfrage.end(rumpf) };
}

test("ein vor SIGTERM begonnener place_call wird nach dem Signal zu Ende gefuehrt und der Prozess endet mit Exit 0", GRENZE, async (t) => {
  const idp = await startIdp();
  const erfolgreich = await starteErfolgreicheAttrappe("stopp", [TENANT]);
  const srv = await starteHermesAufTestdatenbank({
    env: {
      MCP_AUTH: "oauth",
      OAUTH_ISSUER_URL: idp.issuer,
      MULTI_TENANT: "true",
      ...EL_OUTBOUND_BOOT_ENV,
      ...erfolgreich.env,
      SHUTDOWN_DRAIN_TIMEOUT_MS: String(GESAMTFRIST_MS),
    },
    seed: seed(),
  });
  t.after(async () => {
    if (srv.child.exitCode === null) srv.child.kill("SIGKILL");
    await idp.close();
    await erfolgreich.close();
  });
  const rumpf = JSON.stringify(toolCall("place_call", { to: ZIEL_NUMMER, objective: "Termin vereinbaren", opening_sentence: "Es geht um Folgendes: Termin vereinbaren.", language: "de" }));
  const aufruf = sendeAufrufMitSpaeteremRumpf(srv, await idp.sign({ sub: SUBJEKT }), rumpf);
  await abrufMitFrist(`${srv.localUrl}/healthz`);
  const ende = warteAufEnde(srv);

  srv.child.kill("SIGTERM");
  await srv.warteBis(t, () => LOG_SIGNAL.test(srv.stdout));
  aufruf.sendeRumpf();
  const ergebnis = await readToolResult(new Response(await aufruf.antwort));
  const exitCode = await ende;

  assert.notEqual(ergebnis.isError, true, JSON.stringify(ergebnis));
  assert.equal(ergebnis.structuredContent.status, "dialing");
  assert.match(ergebnis.structuredContent.call_id, /^call_/);
  assert.equal(exitCode, 0);
});
