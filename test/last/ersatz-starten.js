import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createPublicKey, verify } from "node:crypto";
import { EventEmitter } from "node:events";
import http from "node:http";
import { connect } from "node:net";
import { after } from "node:test";
import { fileURLToPath } from "node:url";

import { starteAttrappe } from "../anrufe/attrappen-server.js";
import { abrufMitFrist, mitAntwortfrist } from "../gemeinsam/antwortfrist.mjs";
import { ERSATZ_STRIPE_TESTGEHEIMNIS, ERSATZ_ZUGANG_TESTWERT } from "../gemeinsam/erfundene-geheimnisse.js";
import { kindUmgebung } from "../gemeinsam/kind-umgebung.mjs";

const WURZEL = fileURLToPath(new URL("../..", import.meta.url));
const STATUS_PFAD = "/status";
const EINSTELLUNGEN_PFAD = "/ersatz/einstellungen";
const UNERREICHBARE_HERMES_ADRESSE = "http://127.0.0.1:9";
const STARTZEILE = /^\[ersatz\] lauscht auf (\d+)\r?\n/m;

export const ERSATZ_VORGABEN = Object.freeze({
  ERSATZ_STRIPE_GEHEIMNIS: ERSATZ_STRIPE_TESTGEHEIMNIS,
  ERSATZ_ZUGANG: ERSATZ_ZUGANG_TESTWERT,
  HERMES_ADRESSE: UNERREICHBARE_HERMES_ADRESSE,
  PORT: "0",
});

const HUNDERTMAL_SCHNELLER = (pausenMs) =>
  `const echt = globalThis.setTimeout; globalThis.setTimeout = (schritt, ms, ...rest) => echt(schritt, ${JSON.stringify(pausenMs)}.includes(ms) ? ms / 100 : ms, ...rest);`;

const nurDiesePausenKuerzen = (...pausenMs) => ({ NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(HUNDERTMAL_SCHNELLER(pausenMs))}` });

export const KURZE_ZUSTELLPAUSEN = Object.freeze(nurDiesePausenKuerzen(1000));
export const KURZE_STRIPE_PAUSEN = Object.freeze(nurDiesePausenKuerzen(50, 500, 2000, 5000, 15_000));

const beendet = (kind) => kind.exitCode !== null || kind.signalCode !== null;

function beende(kind) {
  if (beendet(kind)) return Promise.resolve();
  const ende = new Promise((fertig) => kind.once("close", fertig));
  kind.kill("SIGTERM");
  return ende;
}

function starteKind(t, umgebung) {
  const kind = spawn(process.execPath, ["scripts/ersatz/server.mjs"], {
    cwd: WURZEL,
    env: kindUmgebung({ ...ERSATZ_VORGABEN, ...umgebung }),
    stdio: ["ignore", "pipe", "pipe"],
  });
  const text = { wert: "" };
  const ereignisse = new EventEmitter();
  const lauscht = new Promise((fertig) => {
    for (const strom of [kind.stdout, kind.stderr]) {
      strom.on("data", (teil) => {
        text.wert += teil;
        const port = STARTZEILE.exec(text.wert)?.[1];
        if (port !== undefined) fertig({ port: Number(port) });
        ereignisse.emit("aenderung", "ersatz");
      });
    }
  });
  const ende = new Promise((fertig) => kind.once("close", (code) => fertig({ code })));
  const stoppe = () => beende(kind);
  t.after(stoppe);
  return { kind, ereignisse, ausgabe: () => text.wert, stoppe, lauschtOderEndet: Promise.race([lauscht, ende]) };
}

export async function ersatzStartEndet(t, umgebung) {
  const { ausgabe, lauschtOderEndet } = starteKind(t, umgebung);
  const { port, code } = await lauschtOderEndet;
  if (port !== undefined) assert.fail(`der Ersatz-Server soll beim Start enden, lauscht aber auf ${port}. Ausgabe:\n${ausgabe()}`);
  return { code, ausgabe: ausgabe() };
}

export function rohAnfrage(url, { methode = "POST", pfad, kopf = {}, koerper = Buffer.alloc(0), laenge = koerper.length, beenden = true }) {
  return new Promise((fertig, fehlschlag) => {
    const anfrage = mitAntwortfrist(http.request(`${url}${pfad}`, { method: methode, headers: { ...kopf, "content-length": String(laenge) } }));
    anfrage.once("response", (antwort) => {
      antwort.resume();
      fertig({ status: antwort.statusCode });
      anfrage.destroy();
    });
    anfrage.on("error", (fehler) => fehlschlag(fehler));
    anfrage.write(koerper, () => undefined);
    if (beenden) anfrage.end();
  });
}

const VOM_SERVER_GETRENNT = new Set(["ECONNRESET", "EPIPE"]);

function sendeKopfUndTeile(verbindung, { pfad, kopf, teile }) {
  const zeilen = [`POST ${pfad} HTTP/1.1`, "Host: ersatz", ...Object.entries(kopf).map(([name, wert]) => `${name}: ${wert}`)];
  verbindung.write(`${zeilen.join("\r\n")}\r\n\r\n`);
  for (const teil of teile) verbindung.write(teil);
}

export function unfertigeAnfrage(url, { pfad, kopf, teile }) {
  const { hostname, port } = new URL(url);
  return new Promise((fertig, fehlschlag) => {
    let gelesen = "";
    const verbindung = mitAntwortfrist(connect({ host: hostname, port: Number(port), allowHalfOpen: true }));
    const ende = (vomServerGeschlossen) => {
      fertig({ status: Number(/^HTTP\/1\.1 (\d{3})/.exec(gelesen)?.[1]), vomServerGeschlossen });
      verbindung.destroy();
    };
    verbindung.on("data", (teil) => (gelesen += teil));
    verbindung.once("connect", () => sendeKopfUndTeile(verbindung, { pfad, kopf, teile }));
    verbindung.once("end", () => ende(true));
    verbindung.on("error", (fehler) => {
      if (!gelesen) return fehlschlag(fehler);
      return ende(VOM_SERVER_GETRENNT.has(fehler.code));
    });
  });
}

export async function stelleEin(url, einstellungen) {
  const antwort = await abrufMitFrist(`${url}${EINSTELLUNGEN_PFAD}`, { method: "POST", headers: { "content-type": "application/json", ...ZUGANGS_KOPF }, body: JSON.stringify(einstellungen) });
  assert.equal(antwort.status, HTTP_OK, `der Ersatz-Server nimmt die Einstellungen ${JSON.stringify(einstellungen)} an, bekam: ${await antwort.text()}`);
}

export function bisZumEndeDerGruppe() {
  const schritte = [];
  after(async () => {
    for (const schritt of schritte.toReversed()) await schritt();
  });
  return { after: (schritt) => schritte.push(schritt) };
}

export async function starteErsatz(t, umgebung = {}, einstellungen = undefined) {
  const { kind, ereignisse, ausgabe, stoppe, lauschtOderEndet } = starteKind(t, umgebung);
  const { port, code } = await lauschtOderEndet;
  if (port === undefined) assert.fail(`der Ersatz-Server soll lauschen, endet aber mit code ${code}. Ausgabe:\n${ausgabe()}`);
  assert.ok(port > 0, `der Ersatz-Server soll in der Startzeile den Port nennen, auf dem er wirklich lauscht. Ausgabe:\n${ausgabe()}`);
  const url = `http://127.0.0.1:${port}`;
  try {
    if (einstellungen !== undefined) await stelleEin(url, einstellungen);
  } catch (fehler) {
    await stoppe();
    throw fehler;
  }
  return {
    url,
    port,
    kind,
    ereignisse,
    ausgabe,
    stoppe,
    hole: (pfad, optionen = {}) => abrufMitFrist(`${url}${pfad}`, optionen),
    status: async () => (await abrufMitFrist(`${url}${STATUS_PFAD}`)).json(),
  };
}

export const zweiRunden = () => new Promise((weiter) => setImmediate(() => setImmediate(weiter)));

export async function offeneAnfragenBis(ersatz, erwartet) {
  let zuletzt = await ersatz.status();
  while (zuletzt.offeneAnfragen !== erwartet) {
    await zweiRunden();
    zuletzt = await ersatz.status();
  }
  return zuletzt.offeneAnfragen;
}

const GLEICHZEITIGE_ANFRAGEN = 50;

export async function legeVieleAn(anzahl, legeAn, gleichzeitig = GLEICHZEITIGE_ANFRAGEN) {
  let naechste = 0;
  const arbeite = async () => {
    while (naechste < anzahl) await legeAn(naechste++);
  };
  await Promise.all(Array.from({ length: gleichzeitig }, arbeite));
}

const HTTP_OK = 200;
const WAHL_PFAD = "/v2/calls";
const BINDUNGS_KOPF = "X-Hermes-Call-Binding";

export const ZUGANGS_KOPF = Object.freeze({ authorization: `Bearer ${ERSATZ_ZUGANG_TESTWERT}` });

function lesbaresJson(roh) {
  try {
    return JSON.parse(roh);
  } catch {
    return null;
  }
}

const istFormular = (kopf) => (kopf["content-type"] ?? "").includes("application/x-www-form-urlencoded");

export async function starteEmpfaenger(t, behandle) {
  const meldungen = [];
  const quelle = new EventEmitter();
  const server = await starteAttrappe((anfrage, antwort) => {
    const teile = [];
    anfrage.on("data", (teil) => teile.push(teil));
    anfrage.on("end", () => {
      const roh = Buffer.concat(teile).toString();
      const daten = lesbaresJson(roh);
      const meldung = {
        methode: anfrage.method,
        pfad: anfrage.url.split("?")[0],
        abfrage: Object.fromEntries(new URL(anfrage.url, "http://empfaenger").searchParams),
        kopf: anfrage.headers,
        roh,
        formular: istFormular(anfrage.headers) ? Object.fromEntries(new URLSearchParams(roh)) : null,
        daten,
        ereignis: daten?.data?.event_type ?? null,
        bein: daten?.data?.payload?.call_control_id ?? null,
      };
      meldungen.push(meldung);
      behandle(meldung, antwort);
      quelle.emit("aenderung", "empfaenger");
    });
  });
  t.after(() => server.close());
  return { url: server.url, quelle, meldungen: () => [...meldungen] };
}

export function antworteMit(antwort, status, koerper = {}) {
  antwort.writeHead(status, { "content-type": "application/json" });
  antwort.end(JSON.stringify(koerper));
}

async function waehleMitZugang(ersatz, koerper) {
  const antwort = await ersatz.hole(WAHL_PFAD, { method: "POST", headers: { "content-type": "application/json", ...ZUGANGS_KOPF }, body: JSON.stringify(koerper) });
  const text = await antwort.text();
  assert.equal(antwort.status, HTTP_OK, `POST ${WAHL_PFAD} mit Zugang antwortet 200 fuer ${koerper.command_id}`);
  return JSON.parse(text);
}

export function waehleAngerufenen(ersatz, { callId, von, ziel }) {
  return waehleMitZugang(ersatz, { command_id: `vorspann-${callId}`, from: von, to: ziel, webhook_url: `http://hermes.invalid/voice/vorspann?callId=${callId}` });
}

export function waehleElBein(ersatz, { callId, von, agentId, token, webhookUrl }) {
  return waehleMitZugang(ersatz, {
    command_id: `vorspann-${callId}-el`,
    from: von,
    to: `sip:${agentId}@sip.rtc.elevenlabs.io`,
    custom_headers: [{ name: BINDUNGS_KOPF, value: token }],
    webhook_url: webhookUrl,
  });
}

const ED25519_SPKI_VORSATZ = Buffer.from("302a300506032b6570032100", "hex");

export function telnyxSignaturGueltig(schluesselBase64, meldung) {
  const signatur = meldung.kopf["telnyx-signature-ed25519"];
  const zeit = meldung.kopf["telnyx-timestamp"];
  if (!signatur || !zeit) return false;
  const schluessel = createPublicKey({ key: Buffer.concat([ED25519_SPKI_VORSATZ, Buffer.from(schluesselBase64, "base64")]), format: "der", type: "spki" });
  return verify(null, Buffer.from(`${zeit}|${meldung.roh}`), schluessel, Buffer.from(signatur, "base64"));
}

const NICHT_DURCHGELEITET = new Set(["host", "content-length", "connection", "transfer-encoding"]);
const durchzuleitenderKopf = (kopf) => Object.fromEntries(Object.entries(kopf).filter(([name]) => !NICHT_DURCHGELEITET.has(name)));
const HTTP_NICHT_ERREICHBAR = 502;

export async function starteDurchleitung(t) {
  const ziel = { url: null };
  const meldungen = [];
  const quelle = new EventEmitter();
  const server = await starteAttrappe((anfrage, antwort) => {
    const teile = [];
    anfrage.on("data", (teil) => teile.push(teil));
    anfrage.on("end", async () => {
      const roh = Buffer.concat(teile);
      const eintrag = { methode: anfrage.method, pfad: anfrage.url.split("?")[0], status: null };
      meldungen.push(eintrag);
      try {
        const ohneKoerper = anfrage.method === "GET" || anfrage.method === "HEAD";
        const weiter = await abrufMitFrist(`${ziel.url}${anfrage.url}`, { method: anfrage.method, headers: durchzuleitenderKopf(anfrage.headers), body: ohneKoerper ? undefined : roh });
        const koerper = Buffer.from(await weiter.arrayBuffer());
        eintrag.status = weiter.status;
        eintrag.antwort = koerper.toString();
        antwort.writeHead(weiter.status, { "content-type": weiter.headers.get("content-type") ?? "text/plain" });
        antwort.end(koerper);
      } catch (fehler) {
        eintrag.status = `nicht erreichbar: ${fehler.message}`;
        antwort.writeHead(HTTP_NICHT_ERREICHBAR);
        antwort.end();
      }
      quelle.emit("aenderung", "durchleitung");
    });
  });
  t.after(() => server.close());
  return { url: server.url, quelle, zeigeAuf: (url) => (ziel.url = url), meldungen: () => meldungen.map((eintrag) => ({ ...eintrag })) };
}
