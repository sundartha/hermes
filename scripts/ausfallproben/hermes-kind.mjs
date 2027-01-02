import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import pg from "pg";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  AUSFALLPROBE_SCHLUESSEL,
  PLATFORM_ALERT_SMS_TO_BEISPIEL,
  STRIPE_GRUNDUMGEBUNG_GEHEIMNIS,
  STRIPE_GRUNDUMGEBUNG_SCHLUESSEL,
} from "../../test/gemeinsam/erfundene-geheimnisse.js";
import { ANFRAGE_FRIST_MS, BEREIT_FRIST_MS, STOPP_FRIST_MS } from "./schwellen.mjs";
import { LOOPBACK } from "./ziel.mjs";

const HIER = path.dirname(fileURLToPath(import.meta.url));
const WURZEL = path.resolve(HIER, "../..");
const NUR_LOOPBACK = pathToFileURL(path.join(HIER, "nur-loopback.mjs")).href;
const BEREIT_TAKT_MS = 200;
const HTTP_OK = 200;
const WIEDERHOLUNG = 2;
const REGISTRIERUNG = "phnum_ausfallprobe";
const GEMEINSAMER_ZEITPLAN = "pgboss";
const FAELLIGE_NUMMERNPRUEFUNG_SQL =
  "INSERT INTO pgboss.job (name, policy) VALUES ('zeitplan_nummern-elevenlabs', 'exclusive') ON CONFLICT DO NOTHING";
const FESTE_OEFFENTLICHE_ADRESSE = `http://${LOOPBACK}:9`;
const VOLLSTAENDIGE_STARTZEILE = /laeuft auf http:\/\/localhost:(\d+)\r?\n/;

export function kindUmgebung({ weicheUrl, datenVerzeichnis, datenbankUrl, kennung }) {
  if (!datenbankUrl) throw new Error("Hermes-Kind braucht eine Datenbankadresse (DATABASE_URL)");
  return {
    DATABASE_URL: datenbankUrl,
    ...(kennung ? { RENDER_INSTANCE_ID: kennung } : {}),
    QUEUE_BACKEND: GEMEINSAMER_ZEITPLAN,
    NODE_ENV: "production",
    HOME: datenVerzeichnis,
    DATA_DIR: datenVerzeichnis,
    PORT: "0",
    PUBLIC_URL: FESTE_OEFFENTLICHE_ADRESSE,
    OUTBOUND_FROZEN: "true",
    PLATFORM_ALERT_SMS_TO: PLATFORM_ALERT_SMS_TO_BEISPIEL,
    BOOTSTRAP_E164: "+4915100000001",
    BOOTSTRAP_PROVIDER: "telnyx",
    SESSION_SECRET: AUSFALLPROBE_SCHLUESSEL.repeat(WIEDERHOLUNG),
    ANTHROPIC_API_KEY: AUSFALLPROBE_SCHLUESSEL,
    TELNYX_API_KEY: AUSFALLPROBE_SCHLUESSEL,
    ELEVENLABS_API_KEY: AUSFALLPROBE_SCHLUESSEL,
    ELEVENLABS_AGENT_ID: "agent_ausfallprobe",
    ELEVENLABS_INBOUND_SIP_USER: "ausfallprobe",
    ELEVENLABS_INBOUND_SIP_PASSWORD: AUSFALLPROBE_SCHLUESSEL,
    ELEVENLABS_INIT_WEBHOOK_TOKEN: AUSFALLPROBE_SCHLUESSEL.repeat(WIEDERHOLUNG),
    ANTHROPIC_BASE_URL: weicheUrl,
    ELEVENLABS_API_BASE: weicheUrl,
    TELNYX_API_BASE: weicheUrl,
    STRIPE_API_BASE: weicheUrl,
    STRIPE_SECRET_KEY: STRIPE_GRUNDUMGEBUNG_SCHLUESSEL,
    STRIPE_WEBHOOK_SECRET: STRIPE_GRUNDUMGEBUNG_GEHEIMNIS,
    STRIPE_STARTER_PRICE_ID: "price_ausfallprobe_starter",
    STRIPE_PLUS_PRICE_ID: "price_ausfallprobe_plus",
    STRIPE_BUSINESS_PRICE_ID: "price_ausfallprobe_business",
    STRIPE_NUMBER_SETUP_PRICE_ID: "price_ausfallprobe_einrichtung",
    WORKOS_API_BASE: weicheUrl,
    EXA_API_BASE: weicheUrl,
  };
}

export function legeDatenVerzeichnisAn() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "ausfallprobe-"));
}

export function raeumeDatenVerzeichnisAuf(datenVerzeichnis) {
  fs.rmSync(datenVerzeichnis, { recursive: true, force: true });
}

export function legeCodeKopieAn(datenVerzeichnis) {
  const kopie = fs.mkdtempSync(path.join(datenVerzeichnis, "code-"));
  fs.cpSync(path.join(WURZEL, "src"), path.join(kopie, "src"), { recursive: true });
  for (const name of ["package.json", "node_modules", "public", "elevenlabs", "apps"])
    fs.symlinkSync(path.join(WURZEL, name), path.join(kopie, name));
  return kopie;
}

export async function saeFaelligeNummernpruefung(datenbankUrl) {
  const client = new pg.Client({ connectionString: datenbankUrl });
  await client.connect();
  try {
    await client.query('UPDATE "number" SET provider_agent_phone_number_id = $1', [REGISTRIERUNG]);
    await client.query(FAELLIGE_NUMMERNPRUEFUNG_SQL);
  } finally {
    await client.end();
  }
}

const SCHADEN_WERTE = ["fehler", "event-loop", "pool"];

async function leseKoerper(antwort) {
  const koerper = await antwort.json().catch(() => null);
  const schaden = antwort.status !== HTTP_OK && SCHADEN_WERTE.includes(koerper?.schaden) ? koerper.schaden : null;
  const instanz = typeof koerper?.instanz === "string" ? koerper.instanz : null;
  return { schaden, instanz };
}

export function messeHealthz(url) {
  const start = performance.now();
  return fetch(`${url}/healthz`, { signal: AbortSignal.timeout(ANFRAGE_FRIST_MS) }).then(
    async (antwort) => {
      const { schaden, instanz } = await leseKoerper(antwort);
      return { status: antwort.status, schaden, instanz, ms: Math.round(performance.now() - start) };
    },
    () => ({ status: null, schaden: null, instanz: null, ms: Math.round(performance.now() - start) }),
  );
}

const warte = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function starteKind({ weicheUrl, datenVerzeichnis, datenbankUrl }) {
  const kennung = `ausfallprobe-${randomUUID()}`;
  const umgebung = kindUmgebung({ weicheUrl, datenVerzeichnis, datenbankUrl, kennung });
  const kopie = legeCodeKopieAn(datenVerzeichnis);
  const prozess = spawn(process.execPath, ["--import", NUR_LOOPBACK, "src/server.ts"], {
    cwd: kopie,
    env: umgebung,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const ausgabe = { text: "" };
  for (const strom of [prozess.stdout, prozess.stderr])
    strom.on("data", (stueck) => (ausgabe.text += stueck));
  const beendet = new Promise((resolve) => prozess.once("exit", resolve));
  return {
    prozess,
    kennung,
    umgebung,
    kopie,
    ausgabe,
    beendet,
    get port() {
      const treffer = ausgabe.text.match(VOLLSTAENDIGE_STARTZEILE);
      return treffer ? Number(treffer[1]) : null;
    },
    get url() {
      return this.port ? `http://${LOOPBACK}:${this.port}` : null;
    },
  };
}

export function mitKind(kind, ergebnis) {
  return { ...ergebnis, kindAusgabeVoll: kind.ausgabe.text };
}

async function antwortetSelbst(kind, messe) {
  if (!kind.url) return false;
  const messung = await messe(kind.url);
  return messung.status === HTTP_OK && Boolean(kind.kennung) && messung.instanz === kind.kennung;
}

export async function warteBereit(kind, optionen = {}) {
  const { messe = messeHealthz, jetzt = Date.now, pause = warte } = optionen;
  const frist = jetzt() + BEREIT_FRIST_MS;
  while (jetzt() < frist) {
    if (kind.prozess.exitCode !== null) return false;
    if (await antwortetSelbst(kind, messe)) return true;
    await pause(BEREIT_TAKT_MS);
  }
  return false;
}

export async function stoppeKind(kind) {
  if (kind.prozess.exitCode !== null) return;
  kind.prozess.kill("SIGTERM");
  const hartAb = setTimeout(() => kind.prozess.kill("SIGKILL"), STOPP_FRIST_MS);
  await kind.beendet;
  clearTimeout(hartAb);
}
