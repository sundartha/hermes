import { execFileSync, spawnSync } from "node:child_process";
import { once } from "node:events";
import { appendFileSync, readFileSync, watch, writeFileSync } from "node:fs";
import { createServer } from "node:net";

import { STAGING_ROUTEN } from "../../scripts/last/ergebnis.js";
import { waehleKunde } from "../../scripts/last/kundenwahl.mjs";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { mitVerbindung } from "../gemeinsam/echtes-postgres.js";
import { leseInhalt } from "./bestand-fuellen.mjs";
import { ergebnisAusZahlen } from "./k6-zahlen.js";
import { kerneJeTeil } from "./nachbau-kerne.mjs";

const KUNDENWEGE = 60;
const HOECHSTENS_AUF_DIE_ANDERE_SEITE_MS = 60_000;
const HOECHSTENS_AUF_EINE_ZU_FRUEHE_RUNDE_MS = 5000;
const STAND_IM_CONTAINER = "/stand";
const ANRUF_SQL = `INSERT INTO call (id, tenant_id, stream_token, direction, status, started_at, ended_at, billed_at)
  SELECT $1, id, $1, 'inbound', 'completed', now()::text, now()::text, now()::text FROM tenant ORDER BY id LIMIT 1`;

const NUMMERN_MIT_BELEG_SQL = "SELECT count(*)::int AS anzahl FROM number WHERE el_inbound_trunk_belegt_at IS NOT NULL";

const [, , protokollDatei, auftragText, ...k6Argumente] = process.argv;
const auftrag = JSON.parse(auftragText);

const dateiAus = (name) => k6Argumente.find((argument) => argument.startsWith(`${name}=`)).slice(name.length + 1);
const docker = (...argumente) => spawnSync("docker", argumente, { encoding: "utf8" }).stdout;
const protokoll = () => readFileSync(protokollDatei, "utf8").split("\n").filter(Boolean).map((zeile) => JSON.parse(zeile));
const halteFest = (eintrag) => appendFileSync(protokollDatei, `${JSON.stringify(eintrag)}\n`);

function containerMit(variable, adresse) {
  const kennungen = docker("ps", "--quiet", "--no-trunc").split("\n").filter(Boolean);
  return JSON.parse(docker("inspect", ...kennungen)).find(({ Config }) => Config.Env.includes(`${variable}=${new URL(adresse).port}`));
}

function hermesUnter(adresse) {
  const container = containerMit("PORT", adresse);
  const umgebung = Object.fromEntries(container.Config.Env.map((eintrag) => eintrag.split(/=(.*)/s).slice(0, 2)));
  const quelle = container.Mounts.find(({ Destination }) => Destination === STAND_IM_CONTAINER).Source;
  return { id: container.Id, umgebung, commit: execFileSync("git", ["-C", quelle, "rev-parse", "HEAD"], { encoding: "utf8" }).trim() };
}

function warteAufEintrag(passt, hoechstensMs) {
  const frist = AbortSignal.timeout(hoechstensMs);
  return new Promise((fertig) => {
    const beobachter = watch(protokollDatei);
    const ende = () => {
      beobachter.close();
      fertig();
    };
    const pruefe = () => protokoll().some(passt) && ende();
    beobachter.on("change", pruefe);
    frist.addEventListener("abort", ende);
    pruefe();
  });
}

async function haengt() {
  const offen = createServer().listen(0, "127.0.0.1");
  await once(offen, "close");
}

function inDatenbank({ umgebung }, arbeit) {
  const adresse = new URL(umgebung.DATABASE_URL);
  adresse.username = "postgres";
  return mitVerbindung(adresse.href, arbeit);
}

async function legeAnrufAn(hermes, kennung) {
  const { rowCount } = await inDatenbank(hermes, (verbindung) => verbindung.query(ANRUF_SQL, [kennung]));
  if (rowCount !== 1) throw new Error("kein Mandant in der Datenbank, der Anruf ist nicht entstanden");
}

function zaehleKundenwege(bestandskunden) {
  const wege = Array.from({ length: KUNDENWEGE }, (_leer, nummer) => waehleKunde(nummer, bestandskunden));
  const neukunden = wege.filter(({ istNeu }) => istNeu).length;
  return { bestandskunden: wege.length - neukunden, neukunden };
}

const { art, ziele, ersatz, bestandskunden } = JSON.parse(readFileSync(dateiAus("LAST_KONFIG"), "utf8"));
const hermes = hermesUnter(ziele[0]);
const { commit } = hermes;
const inhalt = await inDatenbank(hermes, leseInhalt);
const seite = Object.hasOwn(auftrag, commit) ? commit : String(inhalt.kunden);
const runde = protokoll().filter((eintrag) => eintrag.was === "beginn" && eintrag.seite === seite).length + 1;
const { ms, verhalten = {}, verpassteStarts = {}, fehler = {}, meldetBeginnAn } = auftrag[seite];
if (meldetBeginnAn) await abrufMitFrist(meldetBeginnAn);

const kerne = kerneJeTeil({ hermes: hermes.id, postgres: containerMit("PGPORT", hermes.umgebung.DATABASE_URL).Id, ersatz });
const mailversand = Boolean(hermes.umgebung.BREVO_API_KEY || hermes.umgebung.SMTP_HOST);
const { anzahl: nummernMitBeleg } = await inDatenbank(hermes, async (verbindung) => (await verbindung.query(NUMMERN_MIT_BELEG_SQL)).rows[0]);
halteFest({ was: "beginn", runde, commit, seite, art, treiber: k6Argumente.at(-1), kerne, bestandskunden, inhalt, nummernMitBeleg, mailversand, kenntToken: Boolean(process.env.GH_TOKEN) });
await warteAufEintrag((eintrag) => eintrag.was === "beginn" && eintrag.runde === runde && eintrag.seite !== seite, HOECHSTENS_AUF_DIE_ANDERE_SEITE_MS);

const jetzt = verhalten[runde];
if (jetzt === "haengt") await haengt();
if (jetzt === "beendet den Vergleich") {
  process.kill(process.ppid, "SIGTERM");
  await haengt();
}
if (jetzt?.exit) process.exit(jetzt.exit);
if (jetzt === "braucht laenger") {
  await warteAufEintrag((eintrag) => eintrag.was === "beginn" && eintrag.runde === runde + 1, HOECHSTENS_AUF_EINE_ZU_FRUEHE_RUNDE_MS);
}

await legeAnrufAn(hermes, `vergleich-${runde}`);
writeFileSync(
  dateiAus("LAST_ERGEBNIS"),
  JSON.stringify({ ...ergebnisAusZahlen({ zahlen: { dropped_iterations: verpassteStarts[runde] ?? 0, ...fehler[runde] }, routen: STAGING_ROUTEN, ms }), kundenwege: zaehleKundenwege(bestandskunden) }),
);
halteFest({ was: "ende", runde, commit, seite });
