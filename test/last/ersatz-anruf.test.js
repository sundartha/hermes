import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import test from "node:test";

import { starteAttrappe } from "../anrufe/attrappen-server.js";
import {
  mandantenAbruf,
  mitHermesAufPostgresMitMandanten,
  postgresVorhanden,
} from "../anrufe/hermes-mit-postgres.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";
import { EL_INBOUND_ACCESS_BOOT_ENV } from "../helpers.js";
import { freierPort, starteErsatz } from "./ersatz-starten.js";

const ZEITGRENZE_MS = 60_000;
const ANRUF_ZEITGRENZE_MS = 180_000;
const HTTP_OK = 200;
const HTTP_NICHT_UMGESETZT = 501;
const ABGELEHNT = new Set([401, 403]);
const ED25519_ROHSCHLUESSEL_BYTES = 32;
const SCHLUESSEL_PFAD = "/ersatz/telnyx-schluessel";
const UNBEKANNTER_PFAD = "/gibt/es/nicht";
const UNBEKANNTER_TELNYX_PFAD = "/v2/gibt-es-nicht";
const GESPRAECH_MS = "1000";
const ERGEBNIS_ABFRAGE_MS = "200";
const AGENT_ID = "agent_ersatz";
const ZIEL = "+4915112340777";
const VORSPANN_PFAD = "/voice/vorspann";
const INIT_PFAD = "/webhooks/elevenlabs/init";

const MANDANT = Object.freeze({ id: "tenant_ersatz", sub: "sub-ersatz", e164: "+4930555000301", ...kontingentSaat() });

const nichtLeer = (text) => typeof text === "string" && text.trim().length > 0;
const ohneAbfrage = (adresse) => adresse.split("?")[0];
const DURCHGELEITET_OHNE = new Set(["host", "content-length", "connection", "transfer-encoding"]);
const kopfZumWeiterleiten = (kopf) => Object.fromEntries(Object.entries(kopf).filter(([name]) => !DURCHGELEITET_OHNE.has(name)));

async function telnyxSchluessel(ersatz) {
  const antwort = await ersatz.hole(SCHLUESSEL_PFAD);
  const text = (await antwort.text()).trim();
  assert.equal(antwort.status, HTTP_OK, `GET ${SCHLUESSEL_PFAD} antwortet 200 mit dem oeffentlichen Schluessel`);
  return text;
}

function erwarteTelnyxFormat(schluessel) {
  const roh = Buffer.from(schluessel, "base64");
  assert.equal(roh.length, ED25519_ROHSCHLUESSEL_BYTES, `der Schluessel ist ein Ed25519-Rohschluessel in Base64 wie TELNYX_PUBLIC_KEY, bekam ${JSON.stringify(schluessel)}`);
  assert.equal(roh.toString("base64"), schluessel, "der Schluessel ist reines Base64 ohne weitere Zeichen");
}

function erfundenesTelnyxPaar() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const oeffentlich = publicKey.export({ format: "der", type: "spki" });
  return {
    oeffentlichBase64: oeffentlich.subarray(-ED25519_ROHSCHLUESSEL_BYTES).toString("base64"),
    privatPem: privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
    privatDerBase64: privateKey.export({ format: "der", type: "pkcs8" }).toString("base64"),
  };
}

const eintragFuer = (status, methode, pfad) =>
  status.unbekanntePfade?.find((eintrag) => eintrag.methode === methode && eintrag.pfad === pfad);

async function weiterleiten(ziel, anfrage, roh) {
  const ohneKoerper = anfrage.method === "GET" || anfrage.method === "HEAD";
  return abrufMitFrist(`${ziel}${anfrage.url}`, {
    method: anfrage.method,
    headers: kopfZumWeiterleiten(anfrage.headers),
    body: ohneKoerper ? undefined : roh,
  });
}

async function starteDurchleitung(t) {
  const ziel = { url: null };
  const meldungen = [];
  const server = await starteAttrappe((anfrage, antwort) => {
    const teile = [];
    anfrage.on("data", (teil) => teile.push(teil));
    anfrage.on("end", async () => {
      const eintrag = { methode: anfrage.method, pfad: ohneAbfrage(anfrage.url), status: null };
      meldungen.push(eintrag);
      try {
        const weiter = await weiterleiten(ziel.url, anfrage, Buffer.concat(teile));
        const koerper = Buffer.from(await weiter.arrayBuffer());
        eintrag.status = weiter.status;
        antwort.writeHead(weiter.status, { "content-type": weiter.headers.get("content-type") ?? "text/plain" });
        antwort.end(koerper);
      } catch (fehler) {
        eintrag.status = `nicht erreichbar: ${fehler.message}`;
        antwort.writeHead(502);
        antwort.end();
      }
    });
  });
  t.after(() => server.close());
  return {
    url: server.url,
    zeigeAuf: (url) => (ziel.url = url),
    meldungen: () => meldungen.map((eintrag) => ({ ...eintrag })),
  };
}

const hermesUmgebung = (ersatzUrl, schluessel) => ({
  TELNYX_API_BASE: ersatzUrl,
  ELEVENLABS_API_BASE: ersatzUrl,
  ANTHROPIC_BASE_URL: ersatzUrl,
  TELNYX_PUBLIC_KEY: schluessel,
  SKIP_TWILIO_SIGNATURE_CHECK: "false",
  ELEVENLABS_AGENT_ID: AGENT_ID,
  ELEVENLABS_RESULT_POLL_MS: ERGEBNIS_ABFRAGE_MS,
});

const ERGEBNIS_SQL = "SELECT status, summary FROM call WHERE id = $1";
const ergebnisFertig = (zeile) => zeile && zeile.status !== "active" && (zeile.status !== "completed" || zeile.summary);

function ergebnisSteht(t, { sql, warteBis }, callId) {
  return warteBis(t, async () => {
    const [zeile] = (await sql(ERGEBNIS_SQL, [callId])).rows;
    return ergebnisFertig(zeile) ? zeile : null;
  });
}

function erwarteAngenommen(meldungen, pfad) {
  const passend = meldungen.filter((eintrag) => eintrag.pfad === pfad);
  assert.ok(passend.length > 0, `der Ersatz hat ${pfad} an Hermes gemeldet, gesehen: ${JSON.stringify(meldungen)}`);
  assert.ok(passend.every((eintrag) => eintrag.status === HTTP_OK), `Hermes hat jede Meldung an ${pfad} mit 200 angenommen: ${JSON.stringify(passend)}`);
}

test("ERSATZ-START-1: npm run ersatz lauscht auf PORT, GET /status antwortet 200 mit JSON und leerer Liste unbekanntePfade", { timeout: ZEITGRENZE_MS }, async (t) => {
  const port = await freierPort();
  const ersatz = await starteErsatz(t, { PORT: String(port) });
  const antwort = await abrufMitFrist(`http://127.0.0.1:${port}/status`);
  assert.equal(antwort.status, HTTP_OK, "GET /status auf dem Port aus PORT antwortet 200");
  assert.match(antwort.headers.get("content-type") ?? "", /application\/json/, "GET /status antwortet mit JSON");
  const status = await antwort.json();
  assert.ok(Array.isArray(status.unbekanntePfade), `/status enthaelt die Liste unbekanntePfade, bekam ${JSON.stringify(status)}`);
  assert.deepEqual(status.unbekanntePfade, [], "nach dem Start ist kein unbekannter Pfad gezaehlt");
  assert.equal(ersatz.port, port);
});

test("ERSATZ-START-2: ein unbekannter Pfad antwortet 501 und wird je Methode und Pfad ohne Abfrage in /status gezaehlt", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ersatz = await starteErsatz(t);
  const erster = await ersatz.hole(UNBEKANNTER_PFAD);
  await erster.arrayBuffer();
  assert.equal(erster.status, HTTP_NICHT_UMGESETZT, `GET ${UNBEKANNTER_PFAD} antwortet 501`);
  assert.deepEqual(eintragFuer(await ersatz.status(), "GET", UNBEKANNTER_PFAD), { methode: "GET", pfad: UNBEKANNTER_PFAD, anzahl: 1 }, "nach dem ersten Aufruf steht der Pfad mit anzahl 1 in /status");
  const zweiter = await ersatz.hole(`${UNBEKANNTER_PFAD}?versuch=2`);
  await zweiter.arrayBuffer();
  assert.equal(zweiter.status, HTTP_NICHT_UMGESETZT);
  assert.deepEqual(eintragFuer(await ersatz.status(), "GET", UNBEKANNTER_PFAD), { methode: "GET", pfad: UNBEKANNTER_PFAD, anzahl: 2 }, "nach dem zweiten Aufruf steht derselbe Pfad mit anzahl 2 in /status");
});

test("ERSATZ-START-3: ein unbekannter Pfad unter einem bekannten Anbieter antwortet 501 statt still 2xx", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ersatz = await starteErsatz(t);
  const antwort = await ersatz.hole(UNBEKANNTER_TELNYX_PFAD, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  await antwort.arrayBuffer();
  assert.equal(antwort.status, HTTP_NICHT_UMGESETZT, `POST ${UNBEKANNTER_TELNYX_PFAD} antwortet 501`);
  assert.deepEqual(eintragFuer(await ersatz.status(), "POST", UNBEKANNTER_TELNYX_PFAD), { methode: "POST", pfad: UNBEKANNTER_TELNYX_PFAD, anzahl: 1 });
});

test("ERSATZ-SCHLUESSEL-1: GET /ersatz/telnyx-schluessel liefert ohne Einstellung einen Ed25519-Schluessel im Format von TELNYX_PUBLIC_KEY", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ersatz = await starteErsatz(t);
  erwarteTelnyxFormat(await telnyxSchluessel(ersatz));
});

for (const [form, wert] of [
  ["PKCS8-PEM", (paar) => paar.privatPem],
  ["Base64-DER", (paar) => paar.privatDerBase64],
]) {
  test(`ERSATZ-SCHLUESSEL-2 (${form}): mit ERSATZ_TELNYX_SCHLUESSEL ist der oeffentliche Schluessel dessen Gegenstueck und nach einem Neustart derselbe`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const paar = erfundenesTelnyxPaar();
    const umgebung = { ERSATZ_TELNYX_SCHLUESSEL: wert(paar) };
    const erster = await starteErsatz(t, umgebung);
    assert.equal(await telnyxSchluessel(erster), paar.oeffentlichBase64, "der Schluessel gehoert zum privaten Schluessel aus ERSATZ_TELNYX_SCHLUESSEL");
    await erster.stoppe();
    const zweiter = await starteErsatz(t, umgebung);
    assert.equal(await telnyxSchluessel(zweiter), paar.oeffentlichBase64, "nach dem Neustart liefert der Ersatz denselben Schluessel");
  });
}

test("ERSATZ-TTS-1: POST /v1/text-to-speech/{voice}/stream antwortet 200 mit audio/mpeg und mehr als 0 Bytes", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ersatz = await starteErsatz(t);
  const antwort = await ersatz.hole("/v1/text-to-speech/stimme_ersatz/stream", {
    method: "POST",
    headers: { "content-type": "application/json", "xi-api-key": "el-ersatz-erfunden" },
    body: JSON.stringify({ text: "Guten Tag, hier spricht eine KI.", model_id: "eleven_flash_v2_5" }),
  });
  const audio = Buffer.from(await antwort.arrayBuffer());
  assert.equal(antwort.status, HTTP_OK, "der TTS-Pfad antwortet 200");
  assert.match(antwort.headers.get("content-type") ?? "", /^audio\/mpeg/, "der TTS-Pfad antwortet als audio/mpeg");
  assert.ok(audio.length > 0, "der TTS-Pfad liefert mehr als 0 Bytes Audio");
});

test("ERSATZ-ANRUF-1: Hermes waehlt ueber den Ersatz, nimmt seine signierten Ereignisse und die Bindung an, und der Anruf endet completed mit Transkript und Zusammenfassung", { timeout: ANRUF_ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  const durchleitung = await starteDurchleitung(t);
  const ersatz = await starteErsatz(t, {
    HERMES_ADRESSE: durchleitung.url,
    ELEVENLABS_INIT_WEBHOOK_TOKEN: EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INIT_WEBHOOK_TOKEN,
    ELEVENLABS_AGENT_ID: AGENT_ID,
    ERSATZ_GESPRAECH_MS: GESPRAECH_MS,
  });
  const schluessel = await telnyxSchluessel(ersatz);
  const optionen = { env: hermesUmgebung(ersatz.url, schluessel), mandanten: [MANDANT] };
  await mitHermesAufPostgresMitMandanten(t, optionen, async ({ srv, sql, warteBis }) => {
    durchleitung.zeigeAuf(srv.localUrl);
    const mandant = mandantenAbruf(srv, MANDANT.sub);
    const start = await mandant.rufeAn(ZIEL);
    assert.equal(start.status, HTTP_OK, `der Anrufstart ueber POST /api/calls gelingt: ${await start.clone().text()}`);
    const { callId } = await start.json();
    await ergebnisSteht(t, { sql, warteBis }, callId);
    const gelesen = await mandant.hole(`/api/calls/${callId}`);
    assert.equal(gelesen.status, HTTP_OK);
    const anruf = await gelesen.json();
    assert.equal(anruf.status, "completed", `der Anruf endet completed (Grund: ${anruf.failureReason ?? "keiner"})`);
    assert.ok(Array.isArray(anruf.transcript) && anruf.transcript.length >= 1, "der Anruf hat ein Transkript mit mindestens einer Zeile");
    assert.ok(nichtLeer(anruf.summary), `der Anruf hat eine nicht leere Zusammenfassung, bekam ${JSON.stringify(anruf.summary)}`);
    const meldungen = durchleitung.meldungen();
    assert.deepEqual(meldungen.filter((eintrag) => ABGELEHNT.has(eintrag.status)), [], "Hermes lehnt kein Ereignis des Ersatzes mit 401 oder 403 ab");
    erwarteAngenommen(meldungen, VORSPANN_PFAD);
    erwarteAngenommen(meldungen, INIT_PFAD);
  });
});
