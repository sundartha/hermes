import { spawnSync } from "node:child_process";
import { once } from "node:events";
import { readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { mitVerbindung } from "../gemeinsam/echtes-postgres.js";
import { kerneJeTeil } from "./nachbau-kerne.mjs";

const WURZEL = fileURLToPath(new URL("../..", import.meta.url));
const K6_IMAGE = "grafana/k6:1.8.2@sha256:00fdcebafbc86cb0137d429529b1caa401a02e09025f02fc74866fa6e2b004d8";
const K6_ABRUFE = 4;
const LAST_K6 = "k6";
const LAST_ABGEBROCHEN = "abgebrochen";
const LAST_HERMES_ENDET = "hermes-endet";
const LAST_ZWEITER_SERVER_ENDET = "zweiter-server-endet";
const LAST_VERTEILER_ENDET = "verteiler-endet";
const KENNZEICHEN = "hermes-nachbau";
const ABMELDUNG = "/user_management/sessions/logout?return_to=";
const AUFRUFE_FUER_ALLE_SERVER = 10;
const LAST_KUNDIN = "kundin";
const LAST_KAUF = "kauf";
const MAIL_VERSAND = Object.freeze({ methode: "POST", pfad: "/v3/smtp/email" });
const MAIL_FRIST_MS = 180_000;
const PDF_BEGINN = "%PDF-";
const EXIT_ROT = 1;
const HTTP_WEITERLEITUNG = 302;
const ROLLE_SQL = "SELECT rolname AS name, rolsuper AS superuser, rolbypassrls AS bypassrls FROM pg_roles WHERE rolname = current_user";
const BESTAND_SQL = `SELECT (SELECT coalesce(json_agg(email ORDER BY email), '[]') FROM account) AS kunden,
  (SELECT coalesce(json_agg(id ORDER BY id), '[]') FROM call) AS anrufe,
  (SELECT last_vacuum IS NOT NULL AND last_analyze IS NOT NULL FROM pg_stat_user_tables WHERE relname = 'call') AS aufbereitet`;
const ANRUFE_SQL = "SELECT count(*)::int AS zahl FROM call";

const [, , beobachtungsDatei, last, ...k6Argumente] = process.argv;

function docker(...argumente) {
  return spawnSync("docker", argumente, { encoding: "utf8" }).stdout;
}

function laufendeContainer() {
  const kennungen = docker("ps", "--quiet", "--no-trunc").split("\n").filter(Boolean);
  return JSON.parse(docker("inspect", ...kennungen)).map(({ Id, Name, Config, HostConfig }) => ({
    id: Id,
    name: Name,
    image: Config.Image,
    kennung: Config.Labels?.[KENNZEICHEN],
    umgebung: Object.fromEntries(Config.Env.map((eintrag) => eintrag.split(/=(.*)/s).slice(0, 2))),
    grenzen: { nanoCpus: HostConfig.NanoCpus, speicher: HostConfig.Memory, speicherMitAuslagerung: HostConfig.MemorySwap },
  }));
}

function containerMit(alle, variable, port) {
  const treffer = alle.find(({ umgebung }) => umgebung[variable] === port);
  if (treffer === undefined) throw new Error(`kein laufender Container mit ${variable}=${port}`);
  return treffer;
}

function serverHinter(alle, adresse) {
  const { origin } = new URL(adresse);
  const treffer = alle.filter(({ umgebung }) => umgebung.PUBLIC_URL === origin);
  if (treffer.length === 0) throw new Error(`kein laufender Container mit PUBLIC_URL=${origin}`);
  return treffer.sort((links, rechts) => Number(links.umgebung.PORT) - Number(rechts.umgebung.PORT));
}

function verwaltungsAdresse(rollenAdresse) {
  const { port, pathname } = new URL(rollenAdresse);
  return `postgres://postgres@127.0.0.1:${port}${pathname}`;
}

async function ersteZeile(adresse, sql) {
  const { rows } = await mitVerbindung(adresse, (verbindung) => verbindung.query(sql));
  return rows[0];
}

function fahreK6() {
  for (let abruf = 1; abruf < K6_ABRUFE && spawnSync("docker", ["pull", "--quiet", K6_IMAGE]).status !== 0; abruf += 1);
  const ordner = tmpdir();
  const einhaengungen = ["--volume", `${ordner}:${ordner}`, "--volume", `${WURZEL}:${WURZEL}:ro`];
  const nutzer = `${process.getuid()}:${process.getgid()}`;
  const start = ["run", "--rm", "--network", "host", "--user", nutzer, "--env", "K6_NO_USAGE_REPORT=true", ...einhaengungen, K6_IMAGE];
  return spawnSync("docker", [...start, ...k6Argumente], { stdio: "inherit" }).status ?? EXIT_ROT;
}

function dateiAus(name) {
  return k6Argumente.find((argument) => argument.startsWith(`${name}=`)).replace(`${name}=`, "");
}

function protokollVon({ id }) {
  const { stdout, stderr } = spawnSync("docker", ["logs", id], { encoding: "utf8" });
  return `${stdout}\n${stderr}`.split("\n").map((zeile) => zeile.trim()).filter(Boolean);
}

async function schalteMitschriftEin() {
  const { ZUGANGS_KOPF } = await import("./ersatz-starten.js");
  const kopf = { "content-type": "application/json", ...ZUGANGS_KOPF };
  const antwort = await abrufMitFrist(`${ersatz}/ersatz/einstellungen`, { method: "POST", headers: kopf, body: JSON.stringify({ mitschrift: "an" }) });
  if (!antwort.ok) throw new Error(`der Ersatz-Server schaltet die Mitschrift nicht ein: HTTP ${antwort.status}`);
}

async function instanzenHinter(adresse) {
  const instanzen = new Set();
  for (let aufruf = 1; aufruf <= AUFRUFE_FUER_ALLE_SERVER; aufruf += 1) {
    const { instanz } = await (await abrufMitFrist(`${adresse}/healthz`)).json();
    instanzen.add(instanz);
  }
  return [...instanzen];
}

async function ersatzKenntHermesUnter(adresse) {
  const { status } = await abrufMitFrist(`${ersatz}${ABMELDUNG}${encodeURIComponent(adresse)}`, { redirect: "manual" });
  return status === HTTP_WEITERLEITUNG;
}

const istPdf = ({ content }) => Buffer.from(content, "base64").toString("latin1").startsWith(PDF_BEGINN);

function empfaengerMitPdf(mails) {
  return mails.map(({ inhalt }) => JSON.parse(inhalt)).filter(({ attachment = [] }) => attachment.some(istPdf)).map(({ to }) => to[0].email);
}

async function warteAufMailsMitPdf(anzahl) {
  const { leseAnfragen } = await import("../gemeinsam/nachbau.js");
  const nachbau = { hole: (pfad, optionen) => abrufMitFrist(`${ersatz}${pfad}`, optionen) };
  const frist = AbortSignal.timeout(MAIL_FRIST_MS);
  let mails = await leseAnfragen(nachbau, MAIL_VERSAND);
  while (empfaengerMitPdf(mails).length < anzahl && !frist.aborted) {
    const mindestens = mails.length + 1;
    mails = await leseAnfragen(nachbau, { ...MAIL_VERSAND, mindestens }, frist).catch((fehler) => {
      if (frist.aborted) return mails;
      throw fehler;
    });
  }
  return empfaengerMitPdf(mails);
}

async function laeuftBisZumAbbruch(danach) {
  const offen = createServer().listen(0, "127.0.0.1");
  await once(offen, "listening");
  danach();
  await once(offen, "close");
}

const konfigDatei = dateiAus("LAST_KONFIG");
const { art, gespraechMs, ziele, ersatz, kaeufer } = JSON.parse(readFileSync(konfigDatei, "utf8"));
const alle = laufendeContainer();
const server = serverHinter(alle, ziele[0]);
const [hermes] = server;
const verteiler = alle.find(({ kennung, image }) => kennung === hermes.kennung && /\bnginx\b/.test(image));
const rollenAdresse = hermes.umgebung.DATABASE_URL;
const verwaltung = verwaltungsAdresse(rollenAdresse);
const postgres = containerMit(alle, "PGPORT", new URL(rollenAdresse).port);
const beobachtung = { container: { hermes, postgres }, server, kerne: kerneJeTeil({ hermes: hermes.id, postgres: postgres.id, ersatz }), art, gespraechMs, hermesAdresse: ziele[0], ersatzAdresse: ersatz };
const halteFest = () => writeFileSync(beobachtungsDatei, JSON.stringify(beobachtung));
halteFest();

if (last === LAST_ABGEBROCHEN) {
  await laeuftBisZumAbbruch(() => process.kill(process.ppid, "SIGTERM"));
}
const endet = { [LAST_HERMES_ENDET]: hermes, [LAST_ZWEITER_SERVER_ENDET]: server[1], [LAST_VERTEILER_ENDET]: verteiler };
if (Object.hasOwn(endet, last)) {
  if (endet[last] === undefined) throw new Error(`für ${last} fehlt der Container, es laufen: ${alle.map(({ name }) => name).join(", ")}`);
  beobachtung.protokoll = protokollVon(endet[last]);
  halteFest();
  writeFileSync(dateiAus("LAST_ERGEBNIS"), "{}");
  docker("kill", endet[last].id);
  process.exit(0);
}
if (last === LAST_KUNDIN) {
  beobachtung.bestand = await ersteZeile(verwaltung, BESTAND_SQL);
  const { kundinRuftAn } = await import("./nachbau-kundin.js");
  beobachtung.kundin = await kundinRuftAn({ hermes: ziele[0], ersatz, datenbank: verwaltung });
  halteFest();
  writeFileSync(dateiAus("LAST_ERGEBNIS"), "{}");
  process.exit(0);
}
if (last !== LAST_K6 && last !== LAST_KAUF) process.exit(EXIT_ROT);

beobachtung.appStatus = (await abrufMitFrist(`${ziele[0]}/app/`, { redirect: "manual" })).status;
beobachtung.rolle = await ersteZeile(rollenAdresse, ROLLE_SQL);
const { fehlerquote, rueckfrageAnteil, gespraechMs: ersatzGespraechMs, wartezeiten, stripeGrenzen } = await (await abrufMitFrist(`${ersatz}/status`)).json();
beobachtung.ersatzWerte = { fehlerquote, rueckfrageAnteil, gespraechMs: ersatzGespraechMs, wartezeiten };
beobachtung.stripeGrenzen = stripeGrenzen;
if (last === LAST_KAUF) {
  beobachtung.instanzen = await instanzenHinter(ziele[0]);
  beobachtung.ersatzKenntHermesUnterDerselbenAdresse = await ersatzKenntHermesUnter(ziele[0]);
  await schalteMitschriftEin();
}
const vorher = await ersteZeile(verwaltung, ANRUFE_SQL);
const status = fahreK6();
const nachher = await ersteZeile(verwaltung, ANRUFE_SQL);
beobachtung.neueAnrufe = nachher.zahl - vorher.zahl;
if (last === LAST_KAUF && status === 0) beobachtung.mailsMitPdf = await warteAufMailsMitPdf(kaeufer);
halteFest();
process.exit(status);
