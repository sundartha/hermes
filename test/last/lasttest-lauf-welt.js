import assert from "node:assert/strict";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { delimiter, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { STAGING_ADRESSE } from "../../scripts/last/ziel.mjs";
import { neuerTempOrdner } from "../gemeinsam/temp-ordner.mjs";
import { artJobs, ladeLasttest, lastlaufSchritt, umgebungImSchritt, VON_HAND } from "../helpers/lasttest-reihe.js";
import { bashSchritt, runnerUmgebung } from "../helpers/workflow-ausdruck.js";
import { MESSUNG_FERTIG } from "./gestellte-uhr.js";
import { DATENBANK_BEI_RENDER } from "./render-metriken.js";
import { COMMIT, messwertAntwort, ZUGAENGE } from "./staging-zugaenge.js";

const pfad = (name) => fileURLToPath(new URL(name, import.meta.url));
const WURZEL = pfad("../..");
const VORSPANN = new URL("./staging-netz-vorspann.mjs", import.meta.url).href;
const K6_ATTRAPPE = pfad("./k6-attrappe-datei.mjs");
const AUSFUEHRBAR = 0o755;
const LASTLAUF_BEFEHL = ["scripts/last/staging.mjs", "k6"];
export const GUTE_MESSUNG = { fehlerquoteProzent: 0, verloreneAnrufe: 0, wartezeitSekunden: 1, routen: [{ name: "route_place_call", budgetMs: 1000, istMs: 100 }] };
const GEHEIM = ["STAGING_STATUS_TOKEN", "STAGING_ERSATZ_ZUGANG", "STAGING_DATENBANK_URL", "STAGING_METRIK_URL", "STAGING_METRIK_TOKEN", "RENDER_API_KEY"];

const messungsdatei = (ordner) => join(ordner, "messung.json");
const inShell = (teile) => teile.map((teil) => `'${teil}'`).join(" ");
const zeilenAus = (datei) => (existsSync(datei) ? readFileSync(datei, "utf8").trim().split("\n") : []);

async function starteMesswerte(t) {
  const server = createServer(async (anfrage, antwort) => {
    antwort.setHeader("content-type", "application/json");
    antwort.end(await messwertAntwort().text());
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  return `http://metriken.example.invalid:${server.address().port}`;
}

function befehlFuerK6({ messung, k6, secrets, ordner }) {
  const messungDatei = messungsdatei(ordner);
  writeFileSync(messungDatei, JSON.stringify(typeof messung === "function" ? messung(secrets) : messung));
  return typeof k6 === "function" ? k6(secrets) : (k6 ?? [process.execPath, K6_ATTRAPPE, messungDatei]);
}

export async function fahreEchtenLastlaufSchritt(t, art, { messung = GUTE_MESSUNG, k6, netz = {}, beiRender = {}, vorher = () => {}, uhr } = {}) {
  const ablauf = ladeLasttest();
  const job = artJobs(ablauf).find((eintrag) => eintrag.art === art)?.job;
  assert.ok(job, `der Ablauf „Lasttest“ hat einen Job für die Art ${art}`);
  const ordner = neuerTempOrdner();
  const zugaenge = { ...ZUGAENGE, STAGING_DATENBANK_URL: `${DATENBANK_BEI_RENDER}?sslmode=require`, STAGING_METRIK_URL: await starteMesswerte(t) };
  const { github, inputs } = VON_HAND(art);
  const { STAGING_ERSATZ_ADRESSE } = zugaenge;
  const secrets = Object.fromEntries(GEHEIM.map((name) => [name, zugaenge[name]]));
  const lage = { github: { ...github, sha: COMMIT, workspace: ordner }, inputs, runner: { temp: ordner }, secrets, vars: { STAGING_ERSATZ_ADRESSE } };
  const schritt = lastlaufSchritt(job);

  const k6Befehl = befehlFuerK6({ messung, k6, secrets, ordner });
  const programme = join(ordner, "programme");
  mkdirSync(programme);
  const aufruf = join(ordner, "aufruf");
  const echterLauf = inShell([process.execPath, "--import", VORSPANN, join(WURZEL, LASTLAUF_BEFEHL[0]), ...k6Befehl]);
  writeFileSync(join(programme, "node"), `#!/bin/sh\nprintf '%s ' "$@" > '${aufruf}'\n${echterLauf}\nexit $?\n`, { mode: AUSFUEHRBAR });

  const anfragenDatei = join(ordner, "anfragen");
  const eigene = umgebungImSchritt({ ablauf, job, schritt }, lage);
  assert.ok(eigene.ERGEBNIS_DATEI, "der Schritt nennt mit ERGEBNIS_DATEI, wohin das Ergebnis kommt");
  const ergebnisDatei = resolve(ordner, eigene.ERGEBNIS_DATEI);
  vorher(ergebnisDatei);
  const umgebung = runnerUmgebung({
    ...eigene,
    ...netz,
    GITHUB_SHA: COMMIT,
    GITHUB_OUTPUT: join(ordner, "github-output"),
    TEST_STAGING_ADRESSE: STAGING_ADRESSE,
    TEST_RENDER: JSON.stringify(beiRender),
    TEST_ANFRAGEN_DATEI: anfragenDatei,
    ...(uhr && { TEST_UHR: JSON.stringify({ ...uhr, fertigDatei: `${messungsdatei(ordner)}${MESSUNG_FERTIG}` }) }),
    PATH: `${programme}${delimiter}${process.env.PATH}`,
  });
  const lauf = await bashSchritt(schritt, { cwd: ordner, umgebung });
  assert.deepEqual(readFileSync(aufruf, "utf8").trim().split(" "), LASTLAUF_BEFEHL);
  const kurveDatei = eigene.KURVE_DATEI && resolve(ordner, eigene.KURVE_DATEI);
  return { ...lauf, ablauf, job, lage, ordner, secrets, ergebnisDatei, kurveDatei, anfragen: zeilenAus(anfragenDatei) };
}
