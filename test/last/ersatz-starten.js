import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createPublicKey, verify } from "node:crypto";
import { EventEmitter } from "node:events";
import http from "node:http";
import { connect, createServer } from "node:net";
import { fileURLToPath } from "node:url";

import { starteAttrappe } from "../anrufe/attrappen-server.js";
import { abrufMitFrist, mitAntwortfrist } from "../gemeinsam/antwortfrist.mjs";
import { ERSATZ_STRIPE_TESTGEHEIMNIS, ERSATZ_ZUGANG_TESTWERT } from "../gemeinsam/erfundene-geheimnisse.js";
import { kindUmgebung } from "../gemeinsam/kind-umgebung.mjs";

const WURZEL = fileURLToPath(new URL("../..", import.meta.url));
const STATUS_PFAD = "/status";
const UNERREICHBARE_HERMES_ADRESSE = "http://127.0.0.1:9";

export const ERSATZ_VORGABEN = Object.freeze({
  ERSATZ_FEHLERQUOTE: "0",
  ERSATZ_STRIPE_GEHEIMNIS: ERSATZ_STRIPE_TESTGEHEIMNIS,
  ERSATZ_ZUGANG: ERSATZ_ZUGANG_TESTWERT,
  HERMES_ADRESSE: UNERREICHBARE_HERMES_ADRESSE,
});

export function freierPort() {
  return new Promise((fertig, fehlschlag) => {
    const probe = createServer();
    probe.once("error", fehlschlag);
    probe.listen({ port: 0, host: "127.0.0.1" }, () => {
      const { port } = probe.address();
      probe.close(() => fertig(port));
    });
  });
}

const beendet = (kind) => kind.exitCode !== null || kind.signalCode !== null;

async function antwortetAufStatus(url, signal) {
  try {
    const antwort = await abrufMitFrist(`${url}${STATUS_PFAD}`, { signal });
    await antwort.arrayBuffer();
    return antwort.ok;
  } catch {
    return false;
  }
}

async function warteAufBereitschaft(t, { url, kind, ausgabe }) {
  while (!t.signal.aborted) {
    if (beendet(kind)) assert.fail(`npm run ersatz soll lauschen und GET /status mit 200 beantworten; beendet mit code ${kind.exitCode}. Ausgabe:\n${ausgabe()}`);
    if (await antwortetAufStatus(url, t.signal)) return;
    await new Promise((weiter) => setImmediate(weiter));
  }
  assert.fail(`npm run ersatz soll bis zur Zeitgrenze des Tests GET /status mit 200 beantworten. Ausgabe:\n${ausgabe()}`);
}

function beende(kind) {
  if (beendet(kind)) return Promise.resolve();
  const ende = new Promise((fertig) => kind.once("close", fertig));
  process.kill(-kind.pid, "SIGTERM");
  return ende;
}

function starteKind(umgebung, port) {
  return spawn("npm", ["run", "--silent", "ersatz"], {
    cwd: WURZEL,
    env: kindUmgebung({ ...ERSATZ_VORGABEN, ...umgebung, PORT: port }),
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  });
}

export async function ersatzStartEndet(t, umgebung) {
  const port = String(await freierPort());
  const kind = starteKind(umgebung, port);
  const text = { wert: "" };
  for (const strom of [kind.stdout, kind.stderr]) strom.on("data", (teil) => (text.wert += teil));
  const ende = new Promise((fertig) => kind.once("close", (code) => fertig(code)));
  t.after(() => beende(kind));
  const url = `http://127.0.0.1:${port}`;
  while (!beendet(kind) && !t.signal.aborted) {
    if (await antwortetAufStatus(url, t.signal)) assert.fail(`npm run ersatz soll ohne Pflicht-Einstellung mit Exit-Code 1 enden, lauscht aber auf ${port}. Ausgabe:\n${text.wert}`);
    await new Promise((weiter) => setImmediate(weiter));
  }
  const code = await ende;
  return { code, ausgabe: text.wert };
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

export async function starteErsatz(t, umgebung = {}) {
  const port = umgebung.PORT ?? String(await freierPort());
  const kind = starteKind(umgebung, port);
  const text = { wert: "" };
  const ereignisse = new EventEmitter();
  for (const strom of [kind.stdout, kind.stderr]) {
    strom.on("data", (teil) => {
      text.wert += teil;
      ereignisse.emit("aenderung", "ersatz");
    });
  }
  const ausgabe = () => text.wert;
  const stoppe = () => beende(kind);
  t.after(stoppe);
  const url = `http://127.0.0.1:${port}`;
  await warteAufBereitschaft(t, { url, kind, ausgabe });
  return {
    url,
    port: Number(port),
    kind,
    ereignisse,
    ausgabe,
    stoppe,
    hole: (pfad, optionen = {}) => abrufMitFrist(`${url}${pfad}`, optionen),
    status: async () => (await abrufMitFrist(`${url}${STATUS_PFAD}`)).json(),
  };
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
  await antwort.arrayBuffer();
  assert.equal(antwort.status, HTTP_OK, `POST ${WAHL_PFAD} mit Zugang antwortet 200 fuer ${koerper.command_id}`);
}

export function waehleAngerufenen(ersatz, { callId, von, ziel }) {
  return waehleMitZugang(ersatz, { command_id: `vorspann-${callId}`, from: von, to: ziel, webhook_url: `http://hermes.invalid/voice/vorspann?callId=${callId}` });
}

export function waehleElBein(ersatz, { callId, von, agentId, token }) {
  return waehleMitZugang(ersatz, {
    command_id: `vorspann-${callId}-el`,
    from: von,
    to: `sip:${agentId}@sip.rtc.elevenlabs.io`,
    custom_headers: [{ name: BINDUNGS_KOPF, value: token }],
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
