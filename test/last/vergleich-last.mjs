import { execFileSync, spawnSync } from "node:child_process";
import { once } from "node:events";
import { appendFileSync, readFileSync, watch, writeFileSync } from "node:fs";
import { createServer } from "node:net";

import { STAGING_ROUTEN } from "../../scripts/last/ergebnis.js";
import { mitVerbindung } from "../gemeinsam/echtes-postgres.js";
import { kerneJeTeil } from "./nachbau-kerne.mjs";

const HOECHSTENS_AUF_DIE_ANDERE_SEITE_MS = 60_000;
const HOECHSTENS_AUF_EINE_ZU_FRUEHE_RUNDE_MS = 5000;
const ANFRAGEN = 100;
const STAND_IM_CONTAINER = "/stand";
const ANRUF_SQL = `INSERT INTO call (id, tenant_id, stream_token, direction, status, started_at, ended_at, billed_at)
  SELECT $1, id, $1, 'inbound', 'completed', now()::text, now()::text, now()::text FROM tenant ORDER BY id LIMIT 1`;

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

async function legeAnrufAn({ umgebung }, kennung) {
  const adresse = new URL(umgebung.DATABASE_URL);
  adresse.username = "postgres";
  const { rowCount } = await mitVerbindung(adresse.href, (verbindung) => verbindung.query(ANRUF_SQL, [kennung]));
  if (rowCount !== 1) throw new Error("kein Mandant in der Datenbank, der Anruf ist nicht entstanden");
}

const { art, ziele, ersatz } = JSON.parse(readFileSync(dateiAus("LAST_KONFIG"), "utf8"));
const hermes = hermesUnter(ziele[0]);
const { commit } = hermes;
const runde = protokoll().filter((eintrag) => eintrag.was === "beginn" && eintrag.commit === commit).length + 1;
const { ms, verhalten = {}, verpassteStarts = {}, fehler = {} } = auftrag[commit];

const kerne = kerneJeTeil({ hermes: hermes.id, postgres: containerMit("PGPORT", hermes.umgebung.DATABASE_URL).Id, ersatz });
halteFest({ was: "beginn", runde, commit, art, treiber: k6Argumente.at(-1), kerne });
await warteAufEintrag((eintrag) => eintrag.was === "beginn" && eintrag.runde === runde && eintrag.commit !== commit, HOECHSTENS_AUF_DIE_ANDERE_SEITE_MS);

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
  JSON.stringify({
    anfragen: ANFRAGEN,
    httpFehlgeschlagen: 0,
    ablaufFehler: 0,
    abgelehnt: 0,
    fehlerquoteProzent: 0,
    verloreneAnrufe: 0,
    wartezeitSekunden: 1,
    verpassteStarts: verpassteStarts[runde] ?? 0,
    ...fehler[runde],
    routen: Object.entries(STAGING_ROUTEN).map(([name, budgetMs]) => ({ name, budgetMs, mittelMs: ms, istMs: ms })),
  }),
);
halteFest({ was: "ende", runde, commit });
