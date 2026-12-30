import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { EventEmitter, once } from "node:events";
import { createServer } from "node:net";
import test from "node:test";

import { starteAttrappe } from "../anrufe/attrappen-server.js";
import {
  mandantenAbruf,
  mitHermesAufPostgresMitMandanten,
  postgresVorhanden,
} from "../anrufe/hermes-mit-postgres.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { ELEVENLABS_MELDUNGEN_GEHEIMNIS, ERSATZ_ZUGANG_FALSCH, ERSATZ_ZUGANG_TESTWERT } from "../gemeinsam/erfundene-geheimnisse.js";
import { kontingentSaat } from "../gemeinsam/kontingent-saat.js";
import { EL_INBOUND_ACCESS_BOOT_ENV } from "../helpers.js";
import { warteBis } from "../pg-helpers.js";
import { warteAufMeldungen } from "./auf-meldungen-warten.js";
import { ersatzStartEndet, rohAnfrage, starteErsatz, unfertigeAnfrage } from "./ersatz-starten.js";

const ZEITGRENZE_MS = 60_000;
const ANRUF_ZEITGRENZE_MS = 180_000;
const HTTP_OK = 200;
const HTTP_NICHT_UMGESETZT = 501;
const HTTP_NICHT_BERECHTIGT = 401;
const HTTP_ZU_GROSS = 413;
const EIN_MB = 1024 * 1024;
const UEBER_EIN_MB = EIN_MB + 1024;
const ZUGANG_NAME = "ERSATZ_ZUGANG";
const WAHL_PFAD = "/v2/calls";
const TTS_PFAD = /^\/v1\/text-to-speech\/[^/]+\/stream$/;
const ABGELEHNT = new Set([401, 403]);
const ED25519_ROHSCHLUESSEL_BYTES = 32;
const SCHLUESSEL_PFAD = "/ersatz/telnyx-schluessel";
const UNBEKANNTER_PFAD = "/gibt/es/nicht";
const UNBEKANNTER_TELNYX_PFAD = "/v2/gibt-es-nicht";
const GESPRAECH_MS = 1000;
const KUERZESTES_GESPRAECH_MS = GESPRAECH_MS / 2;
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

function ereignisTyp(roh) {
  try {
    return JSON.parse(roh.toString())?.data?.event_type ?? null;
  } catch {
    return null;
  }
}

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
      const roh = Buffer.concat(teile);
      const eintrag = { methode: anfrage.method, pfad: ohneAbfrage(anfrage.url), status: null, ereignis: ereignisTyp(roh), art: null };
      meldungen.push(eintrag);
      try {
        const weiter = await weiterleiten(ziel.url, anfrage, roh);
        const koerper = Buffer.from(await weiter.arrayBuffer());
        eintrag.status = weiter.status;
        eintrag.art = weiter.headers.get("content-type");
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

const TRANSKRIPT_AUFBEWAHRUNG_TAGE = "30";

const hermesUmgebung = (ersatzUrl, schluessel, elevenlabsUrl) => ({
  TELNYX_API_BASE: ersatzUrl,
  TELNYX_API_KEY: ERSATZ_ZUGANG_TESTWERT,
  ELEVENLABS_API_BASE: elevenlabsUrl,
  ANTHROPIC_BASE_URL: ersatzUrl,
  TELNYX_PUBLIC_KEY: schluessel,
  SKIP_TWILIO_SIGNATURE_CHECK: "false",
  ELEVENLABS_AGENT_ID: AGENT_ID,
  ELEVENLABS_RESULT_POLL_MS: ERGEBNIS_ABFRAGE_MS,
  ELEVENLABS_WEBHOOK_SECRET: ELEVENLABS_MELDUNGEN_GEHEIMNIS,
  RETENTION_DAYS: TRANSKRIPT_AUFBEWAHRUNG_TAGE,
});

const ERGEBNIS_SQL = "SELECT status, summary FROM call WHERE id = $1";
const ZEITEN_SQL = "SELECT el_bound_at, ended_at FROM call WHERE id = $1";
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

test("ERSATZ-START-1: mit PORT=0 lauscht npm run ersatz auf dem Port aus seiner Startzeile, GET /status antwortet dort 200 mit JSON und leerer Liste unbekanntePfade", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ersatz = await starteErsatz(t, { PORT: "0" });
  const antwort = await ersatz.hole("/status");
  assert.equal(antwort.status, HTTP_OK, "GET /status auf dem Port aus der Startzeile antwortet 200");
  assert.match(antwort.headers.get("content-type") ?? "", /application\/json/, "GET /status antwortet mit JSON");
  const status = await antwort.json();
  assert.deepEqual(status.unbekanntePfade, [], `/status enthaelt nach dem Start die leere Liste unbekanntePfade, bekam ${JSON.stringify(status)}`);
});

test("ERSATZ-START-4: mit festem PORT will npm run ersatz genau diesen Port; ist er belegt, endet er mit Exit-Code 1 und nennt EADDRINUSE und den Port", { timeout: ZEITGRENZE_MS }, async (t) => {
  const belegt = createServer();
  t.after(() => belegt.close());
  belegt.listen(0);
  await once(belegt, "listening");
  const { port } = belegt.address();
  const { code, ausgabe } = await ersatzStartEndet(t, { PORT: String(port) });
  assert.equal(code, 1, `auf belegtem Port endet der Start mit Exit-Code 1. Ausgabe:\n${ausgabe}`);
  assert.match(ausgabe, new RegExp(`EADDRINUSE.*:${port}\\b`), `die Ausgabe nennt EADDRINUSE und den Port ${port}`);
});

for (const [fall, wert] of [
  ["fehlendem", undefined],
  ["leerem", ""],
]) {
  test(`ERSATZ-START-5: mit ${fall} PORT endet npm run ersatz mit Exit-Code 1 und nennt PORT`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const { code, ausgabe } = await ersatzStartEndet(t, { PORT: wert });
    assert.equal(code, 1, `mit ${fall} PORT endet der Start mit Exit-Code 1. Ausgabe:\n${ausgabe}`);
    assert.match(ausgabe, /\bPORT\b/, "die Ausgabe nennt PORT");
  });
}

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

test("ERSATZ-ANRUF-1: Hermes waehlt ueber den Ersatz, nimmt seine signierten Ereignisse und die Bindung an, und der Anruf endet completed mit Zusammenfassung und ohne sichtbaren Gesprächsverlauf", { timeout: ANRUF_ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return t.skip("kein Postgres");
  const durchleitung = await starteDurchleitung(t);
  const elevenlabsDurchleitung = await starteDurchleitung(t);
  const ersatz = await starteErsatz(t, {
    HERMES_ADRESSE: durchleitung.url,
    ELEVENLABS_INIT_WEBHOOK_TOKEN: EL_INBOUND_ACCESS_BOOT_ENV.ELEVENLABS_INIT_WEBHOOK_TOKEN,
    ELEVENLABS_AGENT_ID: AGENT_ID,
    ELEVENLABS_WEBHOOK_SECRET: ELEVENLABS_MELDUNGEN_GEHEIMNIS,
  }, { gespraechMs: GESPRAECH_MS });
  const schluessel = await telnyxSchluessel(ersatz);
  elevenlabsDurchleitung.zeigeAuf(ersatz.url);
  const optionen = { env: hermesUmgebung(ersatz.url, schluessel, elevenlabsDurchleitung.url), mandanten: [MANDANT] };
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
    assert.deepEqual(anruf.transcript, [], "#8555: der beendete Anruf zeigt keinen Gesprächsverlauf");
    assert.ok(nichtLeer(anruf.summary), `der Anruf hat eine nicht leere Zusammenfassung, bekam ${JSON.stringify(anruf.summary)}`);
    const meldungen = durchleitung.meldungen();
    assert.deepEqual(meldungen.filter((eintrag) => ABGELEHNT.has(eintrag.status)), [], "Hermes lehnt kein Ereignis des Ersatzes mit 401 oder 403 ab");
    erwarteAngenommen(meldungen, VORSPANN_PFAD);
    erwarteAngenommen(meldungen, INIT_PFAD);
    erwarteGespraechsdauer(meldungen, (await sql(ZEITEN_SQL, [callId])).rows[0]);
    erwarteTtsAbruf(elevenlabsDurchleitung.meldungen());
  });
});

function erwarteGespraechsdauer(meldungen, zeiten) {
  const aufgelegt = meldungen.find((eintrag) => eintrag.pfad === VORSPANN_PFAD && eintrag.ereignis === "call.hangup");
  assert.ok(aufgelegt, `der Ersatz meldet call.hangup an ${VORSPANN_PFAD}, gesehen: ${JSON.stringify(meldungen)}`);
  const dauer = Date.parse(zeiten.ended_at) - Date.parse(zeiten.el_bound_at);
  assert.ok(dauer >= KUERZESTES_GESPRAECH_MS, `zwischen Init-Bindung (el_bound_at) und Auflegen (ended_at) liegt mindestens die halbe eingestellte Gespraechsdauer von ${GESPRAECH_MS} ms (Streuung in [0,5·m; 1,5·m]), gemessen ${dauer} ms aus ${JSON.stringify(zeiten)}`);
}

function erwarteTtsAbruf(meldungen) {
  const abrufe = meldungen.filter((eintrag) => eintrag.methode === "POST" && TTS_PFAD.test(eintrag.pfad));
  assert.ok(abrufe.length > 0, `Hermes holt die Eroeffnung ueber den TTS-Pfad des Ersatzes, gesehen: ${JSON.stringify(meldungen)}`);
  for (const abruf of abrufe) {
    assert.equal(abruf.status, HTTP_OK, `der TTS-Abruf ${abruf.pfad} antwortet 200`);
    assert.match(abruf.art ?? "", /^audio\/mpeg/, `der TTS-Abruf ${abruf.pfad} antwortet als audio/mpeg`);
  }
}

async function starteEmpfaenger(t) {
  const meldungen = [];
  const server = await starteAttrappe((anfrage, antwort) => {
    const teile = [];
    anfrage.on("data", (teil) => teile.push(teil));
    anfrage.on("end", () => {
      meldungen.push({ pfad: ohneAbfrage(anfrage.url), roh: Buffer.concat(teile).toString() });
      antwort.writeHead(HTTP_OK, { "content-type": "application/json" });
      antwort.end("{}");
    });
  });
  t.after(() => server.close());
  return { url: server.url, quelle: server.ereignisse, meldungen: () => [...meldungen] };
}

const wahlKoerper = (callId) =>
  JSON.stringify({ command_id: `vorspann-${callId}`, from: MANDANT.e164, to: ZIEL, webhook_url: `http://hermes.invalid${VORSPANN_PFAD}?callId=${callId}` });

function waehleUeber(ersatz, callId, kopf = {}) {
  return ersatz.hole(WAHL_PFAD, { method: "POST", headers: { "content-type": "application/json", ...kopf }, body: wahlKoerper(callId) });
}

const zugangsKopf = (wert) => ({ authorization: `Bearer ${wert}` });

test("ERSATZ-ZUGANG-1: POST /v2/calls ohne Bearer und mit falschem Bearer antwortet 401, und an HERMES_ADRESSE kommt keine Meldung", { timeout: ZEITGRENZE_MS }, async (t) => {
  const empfaenger = await starteEmpfaenger(t);
  const ersatz = await starteErsatz(t, { HERMES_ADRESSE: empfaenger.url });
  for (const [fall, kopf, callId] of [["ohne Bearer", {}, "ohnezugang"], ["mit falschem Bearer", zugangsKopf(ERSATZ_ZUGANG_FALSCH), "falscherzugang"]]) {
    const antwort = await waehleUeber(ersatz, callId, kopf);
    await antwort.arrayBuffer();
    assert.equal(antwort.status, HTTP_NICHT_BERECHTIGT, `POST ${WAHL_PFAD} ${fall} antwortet 401`);
  }
  const erlaubt = await waehleUeber(ersatz, "mitzugang", zugangsKopf(ERSATZ_ZUGANG_TESTWERT));
  await erlaubt.arrayBuffer();
  assert.equal(erlaubt.status, HTTP_OK, `POST ${WAHL_PFAD} mit Bearer gleich ERSATZ_ZUGANG antwortet 200`);
  const meldetErlaubten = () => empfaenger.meldungen().some((meldung) => meldung.roh.includes("cc_callee_mitzugang"));
  await warteBis(t, { quellen: [empfaenger.quelle] }, meldetErlaubten);
  const fremde = empfaenger.meldungen().filter((meldung) => !meldung.roh.includes("mitzugang"));
  assert.deepEqual(fremde, [], "nach einer abgelehnten Wahl schickt der Ersatz nichts an HERMES_ADRESSE");
});

test("ERSATZ-ZUGANG-2: ohne ERSATZ_ZUGANG endet npm run ersatz mit Exit-Code 1 und nennt den Namen der Einstellung", { timeout: ZEITGRENZE_MS }, async (t) => {
  const { code, ausgabe } = await ersatzStartEndet(t, { [ZUGANG_NAME]: undefined });
  assert.equal(code, 1, `ohne ${ZUGANG_NAME} endet der Start mit Exit-Code 1. Ausgabe:\n${ausgabe}`);
  assert.match(ausgabe, new RegExp(ZUGANG_NAME), `die Ausgabe nennt ${ZUGANG_NAME}`);
});

const CHUNK_ENDE = "\r\n";
const alsChunk = (daten) => Buffer.concat([Buffer.from(`${daten.length.toString(16)}${CHUNK_ENDE}`), daten, Buffer.from(CHUNK_ENDE)]);

for (const [fall, kopf, teile] of [
  ["mit angekuendigter Laenge", { "Content-Length": String(UEBER_EIN_MB) }, [Buffer.alloc(1024, "a")]],
  ["gestreamt ohne Laenge und ohne Ende", { "Transfer-Encoding": "chunked" }, [alsChunk(Buffer.alloc(EIN_MB, "a")), alsChunk(Buffer.from("a"))]],
]) {
  test(`ERSATZ-KOERPER-1 (${fall}): ein Koerper ueber 1 MB an einen bekannten Pfad bekommt 413, und der Ersatz schliesst die Verbindung, statt den Rest einzulesen`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const ersatz = await starteErsatz(t);
    const ergebnis = await unfertigeAnfrage(ersatz.url, { pfad: "/v1/messages", kopf: { "Content-Type": "application/json", ...kopf }, teile });
    assert.equal(ergebnis.status, HTTP_ZU_GROSS, `ein Koerper ueber ${EIN_MB} Bytes ${fall} an POST /v1/messages bekommt 413`);
    assert.equal(ergebnis.vomServerGeschlossen, true, "der Ersatz schliesst die Verbindung nach 413, obwohl der Koerper noch nicht zu Ende ist");
  });
}

test("ERSATZ-KOERPER-2: ein unbekannter Pfad antwortet 501, ohne den Koerper zu sammeln", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ersatz = await starteErsatz(t);
  const anfang = Buffer.alloc(1024, "a");
  const ergebnis = await rohAnfrage(ersatz.url, { pfad: UNBEKANNTER_PFAD, koerper: anfang, laenge: UEBER_EIN_MB, beenden: false }).catch((fehler) => ({ fehler }));
  assert.equal(ergebnis.status, HTTP_NICHT_UMGESETZT, `POST ${UNBEKANNTER_PFAD} antwortet 501, bevor der angekuendigte Koerper ganz da ist (${ergebnis.fehler?.message ?? "keine Antwort"})`);
  assert.deepEqual(eintragFuer(await ersatz.status(), "POST", UNBEKANNTER_PFAD), { methode: "POST", pfad: UNBEKANNTER_PFAD, anzahl: 1 }, "der unbekannte Pfad ist in /status gezaehlt");
});

const BINDUNGS_KOPF = "X-Hermes-Call-Binding";
const BINDUNGS_TOKEN = "bindung-ersatz-test";
const HTTP_VERBOTEN = 403;
const HTTP_NICHT_GEFUNDEN = 404;
const KONVERSATION_PFAD = "/v1/convai/conversations/";

function lesbaresJson(roh) {
  try {
    return JSON.parse(roh);
  } catch {
    return null;
  }
}

async function starteSteuerbarenEmpfaenger(t, behandle) {
  const meldungen = [];
  const quelle = new EventEmitter();
  const server = await starteAttrappe((anfrage, antwort) => {
    const teile = [];
    anfrage.on("data", (teil) => teile.push(teil));
    anfrage.on("end", () => {
      const roh = Buffer.concat(teile).toString();
      const daten = lesbaresJson(roh);
      const meldung = { pfad: ohneAbfrage(anfrage.url), adresse: anfrage.url, roh, ereignis: daten?.data?.event_type ?? null, bein: daten?.data?.payload?.call_control_id ?? null, daten };
      meldungen.push(meldung);
      behandle(meldung, { anfrage, antwort });
      quelle.emit("aenderung", "empfaenger");
    });
  });
  t.after(() => server.close());
  return { url: server.url, quelle, meldungen: () => [...meldungen] };
}

function antworteMit(antwort, status) {
  antwort.writeHead(status, { "content-type": "application/json" });
  antwort.end("{}");
}

const wahlNach = (callId, webhookUrl) => JSON.stringify({ command_id: `vorspann-${callId}`, from: MANDANT.e164, to: ZIEL, webhook_url: webhookUrl });

async function waehleMitZugang(ersatz, koerper) {
  const antwort = await ersatz.hole(WAHL_PFAD, { method: "POST", headers: { "content-type": "application/json", ...zugangsKopf(ERSATZ_ZUGANG_TESTWERT) }, body: koerper });
  await antwort.arrayBuffer();
  return antwort.status;
}

async function waehleElBein(ersatz, callId, webhookUrl) {
  const koerper = JSON.stringify({
    command_id: `vorspann-${callId}-el`,
    from: MANDANT.e164,
    to: `sip:${AGENT_ID}@sip.rtc.elevenlabs.io`,
    custom_headers: [{ name: BINDUNGS_KOPF, value: BINDUNGS_TOKEN }],
    webhook_url: webhookUrl,
  });
  assert.equal(await waehleMitZugang(ersatz, koerper), HTTP_OK, "die Wahl des EL-Beins antwortet 200");
}

const meldungVon = (empfaenger, { ereignis, bein }) => empfaenger.meldungen().find((meldung) => meldung.ereignis === ereignis && meldung.bein === bein);

async function erwarteGespraechNichtLaufend(ersatz, kennung) {
  const antwort = await ersatz.hole(`${KONVERSATION_PFAD}${kennung}`, { headers: { "xi-api-key": ERSATZ_ZUGANG_TESTWERT } });
  const koerper = await antwort.text();
  const laeuft = antwort.status === HTTP_OK && lesbaresJson(koerper)?.status === "in-progress";
  assert.equal(laeuft, false, `nach call.hangup bleibt das Gespraech ${kennung} nicht in-progress, bekam ${antwort.status} ${koerper}`);
}

const BEENDEN_UMGEBUNG = Object.freeze({ ELEVENLABS_AGENT_ID: AGENT_ID });
const BEENDEN_EINSTELLUNGEN = Object.freeze({ gespraechMs: GESPRAECH_MS });

test("ERSATZ-ABBRUCH-1: scheitert die Meldung an Hermes mit einem Verbindungsfehler, kommt call.hangup und das Gespraech bleibt nicht in-progress", { timeout: ZEITGRENZE_MS }, async (t) => {
  const empfaenger = await starteSteuerbarenEmpfaenger(t, (meldung, { anfrage, antwort }) => {
    if (meldung.ereignis === "call.answered") return anfrage.socket.destroy();
    return antworteMit(antwort, HTTP_OK);
  });
  const ersatz = await starteErsatz(t, { ...BEENDEN_UMGEBUNG, HERMES_ADRESSE: empfaenger.url }, BEENDEN_EINSTELLUNGEN);
  const callId = "meldefehler";
  assert.equal(await waehleMitZugang(ersatz, wahlKoerper(callId)), HTTP_OK);
  const bein = `cc_callee_${callId}`;
  await warteBis(t, { quellen: [empfaenger.quelle] }, () => meldungVon(empfaenger, { ereignis: "call.hangup", bein }));
  await erwarteGespraechNichtLaufend(ersatz, `conv_${callId}`);
});

test("ERSATZ-ABBRUCH-2: lehnt Hermes die Init-Bindung ab, kommt kein call.answered des EL-Beins und der Anruf wird mit call.hangup beendet", { timeout: ZEITGRENZE_MS }, async (t) => {
  const empfaenger = await starteSteuerbarenEmpfaenger(t, (meldung, { antwort }) => antworteMit(antwort, meldung.pfad === INIT_PFAD ? HTTP_VERBOTEN : HTTP_OK));
  const ersatz = await starteErsatz(t, { ...BEENDEN_UMGEBUNG, HERMES_ADRESSE: empfaenger.url }, BEENDEN_EINSTELLUNGEN);
  const callId = "bindungabgelehnt";
  assert.equal(await waehleMitZugang(ersatz, wahlKoerper(callId)), HTTP_OK);
  await warteBis(t, { quellen: [empfaenger.quelle] }, () => meldungVon(empfaenger, { ereignis: "call.answered", bein: `cc_callee_${callId}` }));
  await waehleElBein(ersatz, callId);
  await warteBis(t, { quellen: [empfaenger.quelle] }, () => empfaenger.meldungen().find((meldung) => meldung.ereignis === "call.hangup"));
  const bindungen = empfaenger.meldungen().filter((meldung) => meldung.pfad === INIT_PFAD);
  assert.equal(bindungen.length, 1, "der Ersatz hat die Bindung genau einmal versucht");
  assert.equal(meldungVon(empfaenger, { ereignis: "call.answered", bein: `cc_el_${callId}` }), undefined, "nach abgelehnter Bindung meldet der Ersatz kein call.answered des EL-Beins");
  await erwarteGespraechNichtLaufend(ersatz, bindungen[0].daten.conversation_id);
});

const KURZES_GESPRAECH_MS = 100;

test("ERSATZ-ABBRUCH-3: bleibt nach call.answered die Wahl des EL-Beins aus, kommt call.hangup ohne Init-Bindung und das Gespraech bleibt nicht in-progress", { timeout: ZEITGRENZE_MS }, async (t) => {
  const empfaenger = await starteSteuerbarenEmpfaenger(t, (meldung, { antwort }) => antworteMit(antwort, HTTP_OK));
  const ersatz = await starteErsatz(t, { ...BEENDEN_UMGEBUNG, HERMES_ADRESSE: empfaenger.url }, { gespraechMs: KURZES_GESPRAECH_MS });
  const callId = "ohneelwahl";
  const bein = `cc_callee_${callId}`;
  assert.equal(await waehleMitZugang(ersatz, wahlKoerper(callId)), HTTP_OK);
  await warteAufMeldungen(t, empfaenger, { worauf: `call.cost für ${bein}`, bedingung: () => meldungVon(empfaenger, { ereignis: "call.cost", bein }) });
  assert.deepEqual(empfaenger.meldungen().map((meldung) => meldung.ereignis), ["call.answered", "call.hangup", "call.cost"], "ohne EL-Wahl meldet der Ersatz nur call.answered, danach call.hangup und die Kosten, keine Bindung");
  await erwarteGespraechNichtLaufend(ersatz, `conv_${callId}`);
});

test("ERSATZ-ABBRUCH-4: beantwortet Hermes die Init-Bindung nie, beendet der Ersatz den Anruf mit call.hangup und das Gespraech bleibt nicht in-progress", { timeout: ZEITGRENZE_MS }, async (t) => {
  const offen = {};
  const empfaenger = await starteSteuerbarenEmpfaenger(t, (meldung, { antwort }) => {
    if (meldung.pfad === INIT_PFAD) offen.antwort = antwort;
    else antworteMit(antwort, HTTP_OK);
  });
  const ersatz = await starteErsatz(t, { ...BEENDEN_UMGEBUNG, HERMES_ADRESSE: empfaenger.url }, BEENDEN_EINSTELLUNGEN);
  const callId = "bindunghaengt";
  const bein = `cc_callee_${callId}`;
  try {
    assert.equal(await waehleMitZugang(ersatz, wahlKoerper(callId)), HTTP_OK);
    await warteBis(t, { quellen: [empfaenger.quelle] }, () => meldungVon(empfaenger, { ereignis: "call.answered", bein }));
    await waehleElBein(ersatz, callId);
    await warteBis(t, { quellen: [empfaenger.quelle] }, () => meldungVon(empfaenger, { ereignis: "call.hangup", bein }));
    await erwarteGespraechNichtLaufend(ersatz, `conv_${callId}`);
  } finally {
    offen.antwort?.destroy();
  }
});

const aktionsPfad = (callId, aktion) => `${WAHL_PFAD}/cc_callee_${callId}/actions/${aktion}`;

async function steuere(ersatz, pfad, kopf = zugangsKopf(ERSATZ_ZUGANG_TESTWERT)) {
  const antwort = await ersatz.hole(pfad, { method: "POST", headers: { "content-type": "application/json", ...kopf }, body: "{}" });
  return { status: antwort.status, koerper: lesbaresJson(await antwort.text()) };
}

test("ERSATZ-AKTION-1: playback_start und bridge antworten 200 mit data, eine unbekannte Aktion antwortet 501 und wird gezaehlt", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ersatz = await starteErsatz(t);
  for (const aktion of ["playback_start", "bridge"]) {
    const { status, koerper } = await steuere(ersatz, aktionsPfad("aktion", aktion));
    assert.equal(status, HTTP_OK, `die Aktion ${aktion} antwortet 200`);
    assert.ok(koerper?.data, `die Aktion ${aktion} antwortet mit dem Feld data`);
  }
  assert.deepEqual((await ersatz.status()).unbekanntePfade, [], "bekannte Aktionen zaehlen nicht als unbekannter Pfad");
  const unbekannt = aktionsPfad("aktion", "gibt_es_nicht");
  assert.equal((await steuere(ersatz, unbekannt)).status, HTTP_NICHT_UMGESETZT, "eine unbekannte Aktion antwortet 501 statt still 200");
  assert.deepEqual((await ersatz.status()).unbekanntePfade, [{ methode: "POST", pfad: unbekannt, anzahl: 1 }], "die unbekannte Aktion steht in /status");
});

test("ERSATZ-ZUGANG-3: hangup eines laufenden Anrufs ohne Bearer und mit falschem Bearer antwortet 401 und loest kein call.hangup aus, mit Zugang schon", { timeout: ZEITGRENZE_MS }, async (t) => {
  const empfaenger = await starteSteuerbarenEmpfaenger(t, (meldung, { antwort }) => antworteMit(antwort, HTTP_OK));
  const ersatz = await starteErsatz(t, { ELEVENLABS_AGENT_ID: AGENT_ID, HERMES_ADRESSE: empfaenger.url });
  const aufgelegt = (callId) => meldungVon(empfaenger, { ereignis: "call.hangup", bein: `cc_callee_${callId}` });
  for (const callId of ["geschuetzt", "erlaubt"]) {
    assert.equal(await waehleMitZugang(ersatz, wahlKoerper(callId)), HTTP_OK);
    await warteBis(t, { quellen: [empfaenger.quelle] }, () => meldungVon(empfaenger, { ereignis: "call.answered", bein: `cc_callee_${callId}` }));
  }
  for (const [fall, kopf] of [["ohne Bearer", {}], ["mit falschem Bearer", zugangsKopf(ERSATZ_ZUGANG_FALSCH)]])
    assert.equal((await steuere(ersatz, aktionsPfad("geschuetzt", "hangup"), kopf)).status, HTTP_NICHT_BERECHTIGT, `hangup ${fall} antwortet 401`);
  assert.equal((await steuere(ersatz, aktionsPfad("erlaubt", "hangup"))).status, HTTP_OK, "hangup mit Zugang antwortet 200");
  await warteBis(t, { quellen: [empfaenger.quelle] }, () => aufgelegt("erlaubt"));
  assert.equal(aufgelegt("geschuetzt"), undefined, "ein abgelehntes hangup schickt kein call.hangup an HERMES_ADRESSE");
});

test("ERSATZ-GESPRAECH-1: waehrend Hermes die Init-Bindung noch beantwortet, antwortet GET des Gespraechs nicht 404", { timeout: ZEITGRENZE_MS }, async (t) => {
  const offen = {};
  const empfaenger = await starteSteuerbarenEmpfaenger(t, (meldung, { antwort }) => {
    if (meldung.pfad === INIT_PFAD) offen.antwort = antwort;
    else antworteMit(antwort, HTTP_OK);
  });
  const ersatz = await starteErsatz(t, { ...BEENDEN_UMGEBUNG, HERMES_ADRESSE: empfaenger.url }, BEENDEN_EINSTELLUNGEN);
  const callId = "bindungoffen";
  try {
    assert.equal(await waehleMitZugang(ersatz, wahlKoerper(callId)), HTTP_OK);
    await warteBis(t, { quellen: [empfaenger.quelle] }, () => meldungVon(empfaenger, { ereignis: "call.answered", bein: `cc_callee_${callId}` }));
    await waehleElBein(ersatz, callId);
    const bindung = await warteBis(t, { quellen: [empfaenger.quelle] }, () => offen.antwort && empfaenger.meldungen().find((meldung) => meldung.pfad === INIT_PFAD));
    const kennung = bindung.daten.conversation_id;
    const antwort = await ersatz.hole(`${KONVERSATION_PFAD}${kennung}`, { headers: { "xi-api-key": ERSATZ_ZUGANG_TESTWERT } });
    const koerper = await antwort.text();
    assert.notEqual(antwort.status, HTTP_NICHT_GEFUNDEN, `waehrend der Init-Bindung kennt der Ersatz das Gespraech ${kennung}, bekam ${antwort.status} ${koerper}`);
    assert.equal(antwort.status, HTTP_OK, `GET ${KONVERSATION_PFAD}${kennung} antwortet waehrend der Bindung 200`);
  } finally {
    if (offen.antwort) antworteMit(offen.antwort, HTTP_VERBOTEN);
  }
});

test("ERSATZ-ZIEL-1: eine webhook_url ohne fuehrenden Schraegstrich im Pfad fuehrt zu keiner Meldung an einen anderen Host als HERMES_ADRESSE", { timeout: ZEITGRENZE_MS }, async (t) => {
  const hermes = await starteSteuerbarenEmpfaenger(t, (meldung, { antwort }) => antworteMit(antwort, HTTP_OK));
  const fremd = await starteSteuerbarenEmpfaenger(t, (meldung, { antwort }) => antworteMit(antwort, HTTP_OK));
  const ersatz = await starteErsatz(t, { ...BEENDEN_UMGEBUNG, HERMES_ADRESSE: hermes.url }, BEENDEN_EINSTELLUNGEN);
  const fremderHost = new URL(fremd.url).host;
  await waehleMitZugang(ersatz, wahlNach("umgeleitet", `x:@${fremderHost}${VORSPANN_PFAD}?callId=umgeleitet`));
  const callId = "danach";
  assert.equal(await waehleMitZugang(ersatz, wahlKoerper(callId)), HTTP_OK);
  await warteBis(t, { quellen: [hermes.quelle] }, () => meldungVon(hermes, { ereignis: "call.answered", bein: `cc_callee_${callId}` }));
  assert.deepEqual(fremd.meldungen(), [], `aus der webhook_url x:@${fremderHost}… schickt der Ersatz nichts an einen anderen Host als HERMES_ADRESSE`);
});

const LAUFENDES_GESPRAECH_MS = 600_000;
const LEITUNGS_EREIGNISSE = Object.freeze(["call.answered", "call.playback.ended", "call.hangup"]);
const angerufenenAdresse = (callId) => `${VORSPANN_PFAD}?callId=${callId}`;
const elAdresse = (callId) => `${angerufenenAdresse(callId)}&bein=el`;

async function starteBeideLeitungen(t, callId, elWebhookUrl) {
  const hermes = await starteSteuerbarenEmpfaenger(t, (meldung, { antwort }) => antworteMit(antwort, HTTP_OK));
  const ersatz = await starteErsatz(t, { ...BEENDEN_UMGEBUNG, HERMES_ADRESSE: hermes.url }, { gespraechMs: LAUFENDES_GESPRAECH_MS });
  const wartet = (ereignis, bein) => warteBis(t, { quellen: [hermes.quelle] }, () => meldungVon(hermes, { ereignis, bein }));
  assert.equal(await waehleMitZugang(ersatz, wahlKoerper(callId)), HTTP_OK);
  await waehleElBein(ersatz, callId, elWebhookUrl);
  await wartet("call.answered", `cc_el_${callId}`);
  return { hermes, ersatz, wartet };
}

async function legeBeideAuf({ ersatz, wartet }, callId) {
  for (const bein of [`cc_el_${callId}`, `cc_callee_${callId}`]) {
    assert.equal((await steuere(ersatz, `${WAHL_PFAD}/${bein}/actions/hangup`)).status, HTTP_OK, `hangup von ${bein} antwortet 200`);
    await wartet("call.hangup", bein);
  }
}

const adressenVon = (empfaenger, bein) =>
  empfaenger.meldungen().filter((meldung) => meldung.bein === bein && LEITUNGS_EREIGNISSE.includes(meldung.ereignis)).map(({ ereignis, adresse }) => ({ ereignis, adresse }));

for (const [fall, callId, elWebhook, elErwartet] of [
  ["ERSATZ-ADRESSE-1: hat die Wahl der ElevenLabs-Leitung eine eigene webhook_url, meldet der Ersatz jede Leitung an Pfad und Abfrage ihrer eigenen Wahl", "eigeneadresse", (id) => `http://hermes.invalid${elAdresse(id)}`, elAdresse],
  ["ERSATZ-ADRESSE-2: fehlt der Wahl der ElevenLabs-Leitung die webhook_url, meldet der Ersatz auch sie an die Adresse des Angerufenen", "ohneeigene", () => undefined, angerufenenAdresse],
]) {
  test(fall, { timeout: ZEITGRENZE_MS }, async (t) => {
    const welt = await starteBeideLeitungen(t, callId, elWebhook(callId));
    await legeBeideAuf(welt, callId);
    assert.deepEqual(
      adressenVon(welt.hermes, `cc_el_${callId}`),
      ["call.answered", "call.hangup"].map((ereignis) => ({ ereignis, adresse: elErwartet(callId) })),
      "Abheben und Auflegen der ElevenLabs-Leitung kommen an der erwarteten Adresse an",
    );
    assert.deepEqual(
      adressenVon(welt.hermes, `cc_callee_${callId}`),
      LEITUNGS_EREIGNISSE.map((ereignis) => ({ ereignis, adresse: angerufenenAdresse(callId) })),
      "alle Meldungen des Angerufenen kommen an der Adresse aus seiner Wahl an",
    );
  });
}

test("ERSATZ-ZIEL-2: nennt die webhook_url der ElevenLabs-Leitung einen anderen Host, gehen ihre Meldungen trotzdem nur an HERMES_ADRESSE", { timeout: ZEITGRENZE_MS }, async (t) => {
  const fremd = await starteSteuerbarenEmpfaenger(t, (meldung, { antwort }) => antworteMit(antwort, HTTP_OK));
  const callId = "fremderhost";
  const welt = await starteBeideLeitungen(t, callId, `${fremd.url}${elAdresse(callId)}`);
  await legeBeideAuf(welt, callId);
  assert.deepEqual(fremd.meldungen(), [], "an den Host aus der webhook_url schickt der Ersatz nichts");
});

const HTTP_NICHT_VERARBEITBAR = 422;
const BEREITS_BEENDET = "90018";
const UNERREICHBARE_ADRESSE = "http://127.0.0.1:9";
const STARTZEILE = /^\[ersatz\] lauscht auf \d+$/;
const HINWEIS_OHNE_ADRESSE = /ohne HERMES_ADRESSE.*keine Anrufe/;

async function leitungsStand(ersatz, leitung) {
  const antwort = await ersatz.hole(`${WAHL_PFAD}/${leitung}`, { headers: zugangsKopf(ERSATZ_ZUGANG_TESTWERT) });
  assert.equal(antwort.status, HTTP_OK, `der Ersatz kennt die Leitung ${leitung}`);
  const { is_alive: lebt, end_time: beendetUm } = (await antwort.json()).data;
  return { lebt, beendetUm };
}

async function waehleBeideLeitungen(ersatz, callId) {
  const kennungen = [];
  for (const befehl of [`vorspann-${callId}`, `vorspann-${callId}-el`]) {
    const antwort = await waehleUndLies(ersatz, { command_id: befehl, from: MANDANT.e164, to: ZIEL });
    kennungen.push(antwort.data.call_control_id);
  }
  return kennungen;
}

async function waehleUndLies(ersatz, koerper) {
  const antwort = await ersatz.hole(WAHL_PFAD, { method: "POST", headers: { "content-type": "application/json", ...zugangsKopf(ERSATZ_ZUGANG_TESTWERT) }, body: JSON.stringify(koerper) });
  assert.equal(antwort.status, HTTP_OK, `die Wahl ${koerper.command_id} antwortet 200`);
  return antwort.json();
}

test("Ohne HERMES_ADRESSE bleibt ein gewaehlter Anruf bestehen, bis jemand auflegt, und jede Leitung laesst sich genau einmal auflegen", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ersatz = await starteErsatz(t, { HERMES_ADRESSE: "" });
  assert.deepEqual(await waehleBeideLeitungen(ersatz, "selbstgesteuert"), ["cc_callee_selbstgesteuert", "cc_el_selbstgesteuert"]);
  for (const leitung of ["cc_callee_selbstgesteuert", "cc_el_selbstgesteuert"]) {
    assert.deepEqual(await leitungsStand(ersatz, leitung), { lebt: false, beendetUm: undefined }, `${leitung} ist weder abgehoben noch beendet`);
    assert.equal((await steuere(ersatz, `${WAHL_PFAD}/${leitung}/actions/hangup`)).status, HTTP_OK, `das erste Auflegen von ${leitung} gelingt`);
    const zweites = await steuere(ersatz, `${WAHL_PFAD}/${leitung}/actions/hangup`);
    const [{ code }] = zweites.koerper.errors ?? [{}];
    assert.deepEqual({ status: zweites.status, code }, { status: HTTP_NICHT_VERARBEITBAR, code: BEREITS_BEENDET }, `${leitung} ist nach dem ersten Auflegen beendet`);
  }
});

for (const [fall, adresse] of [
  ["fehlender", undefined],
  ["leerer", ""],
]) {
  test(`Mit ${fall} HERMES_ADRESSE sagt der Ersatz beim Start, dass er keine Anrufe durchspielt, und meldet auch bei Wahl und Auflegen keinen Fehler`, { timeout: ZEITGRENZE_MS }, async (t) => {
    const ersatz = await starteErsatz(t, { HERMES_ADRESSE: adresse, ELEVENLABS_WEBHOOK_SECRET: ELEVENLABS_MELDUNGEN_GEHEIMNIS });
    for (const leitung of await waehleBeideLeitungen(ersatz, "ohnemeldung")) await steuere(ersatz, `${WAHL_PFAD}/${leitung}/actions/hangup`);
    await ersatz.stoppe();
    const zeilen = ersatz.ausgabe().split(/\r?\n/);
    const weitereZeilen = zeilen.filter((zeile) => zeile !== "" && !STARTZEILE.test(zeile));
    assert.equal(weitereZeilen.length, 1, `neben der Startzeile steht nur der Hinweis in der Ausgabe, bekam ${JSON.stringify(weitereZeilen)}`);
    assert.match(weitereZeilen[0], HINWEIS_OHNE_ADRESSE);
  });
}

test("Ist HERMES_ADRESSE gesetzt, aber nicht erreichbar, spielt der Ersatz den Anruf durch und beendet ihn, ohne den Hinweis auf eine fehlende Adresse", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ersatz = await starteErsatz(t, { HERMES_ADRESSE: UNERREICHBARE_ADRESSE });
  assert.equal(await waehleMitZugang(ersatz, wahlKoerper("unerreichbar")), HTTP_OK);
  const beendet = await warteBis(t, { quellen: [ersatz.ereignisse] }, async () => (await leitungsStand(ersatz, "cc_callee_unerreichbar")).beendetUm);
  assert.ok(Date.parse(beendet) > 0, `der Anruf hat einen Endzeitpunkt, bekam ${beendet}`);
  await ersatz.stoppe();
  assert.doesNotMatch(ersatz.ausgabe(), HINWEIS_OHNE_ADRESSE);
});
