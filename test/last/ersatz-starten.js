import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import http from "node:http";
import { connect, createServer } from "node:net";
import { fileURLToPath } from "node:url";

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
