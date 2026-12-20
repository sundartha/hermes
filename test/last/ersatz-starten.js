import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { ERSATZ_STRIPE_TESTGEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { kindUmgebung } from "../gemeinsam/kind-umgebung.mjs";

const WURZEL = fileURLToPath(new URL("../..", import.meta.url));
const STATUS_PFAD = "/status";
const UNERREICHBARE_HERMES_ADRESSE = "http://127.0.0.1:9";

export const ERSATZ_VORGABEN = Object.freeze({
  ERSATZ_FEHLERQUOTE: "0",
  ERSATZ_STRIPE_GEHEIMNIS: ERSATZ_STRIPE_TESTGEHEIMNIS,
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

export async function starteErsatz(t, umgebung = {}) {
  const port = umgebung.PORT ?? String(await freierPort());
  const kind = spawn("npm", ["run", "--silent", "ersatz"], {
    cwd: WURZEL,
    env: kindUmgebung({ ...ERSATZ_VORGABEN, ...umgebung, PORT: port }),
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  });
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
