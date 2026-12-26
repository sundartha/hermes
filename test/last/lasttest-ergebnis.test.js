import assert from "node:assert/strict";
import { once } from "node:events";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { delimiter, dirname, join, relative, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { STAGING_ADRESSE } from "../../scripts/last/ziel.mjs";
import { neuerTempOrdner } from "../gemeinsam/temp-ordner.mjs";
import { artJobs, ladeLasttest, lastlaufSchritt, umgebungImSchritt, VON_HAND } from "../helpers/lasttest-reihe.js";
import { ABGEBROCHEN, GRUEN, ROT, bashSchritt, laufendeSchritte, runnerUmgebung, textMitAusdruecken } from "../helpers/workflow-ausdruck.js";
import { COMMIT, messwertAntwort, ZUGAENGE } from "./staging-zugaenge.js";

const pfad = (name) => fileURLToPath(new URL(name, import.meta.url));
const WURZEL = pfad("../..");
const VORSPANN = new URL("./staging-netz-vorspann.mjs", import.meta.url).href;
const K6_ATTRAPPE = pfad("./k6-attrappe-datei.mjs");
const AUSFUEHRBAR = 0o755;
const LASTLAUF_BEFEHL = ["scripts/last/staging.mjs", "k6"];
const GUTE_MESSUNG = { fehlerquoteProzent: 0, verloreneAnrufe: 0, wartezeitSekunden: 1, routen: [{ name: "route_place_call", budgetMs: 1000, istMs: 100 }] };
const K6_BEENDET_DEN_LAUF = ["sh", "-c", "kill -9 $PPID"];
const GEHEIM = ["STAGING_STATUS_TOKEN", "STAGING_ERSATZ_ZUGANG", "STAGING_DATENBANK_URL", "STAGING_METRIK_URL", "STAGING_METRIK_TOKEN", "RENDER_API_KEY"];

const inShell = (teile) => teile.map((teil) => `'${teil}'`).join(" ");
const letzteZeile = (text) => {
  const zeilen = text.trim().split("\n");
  return zeilen.at(-1);
};
const lies = (datei) => JSON.parse(readFileSync(datei, "utf8"));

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

async function fahreEchtenLastlaufSchritt(t, art, { messung = GUTE_MESSUNG, k6, netz = {}, vorher = () => {} } = {}) {
  const ablauf = ladeLasttest();
  const job = artJobs(ablauf).find((eintrag) => eintrag.art === art)?.job;
  assert.ok(job, `der Ablauf „Lasttest“ hat einen Job für die Art ${art}`);
  const ordner = neuerTempOrdner();
  const zugaenge = { ...ZUGAENGE, STAGING_METRIK_URL: await starteMesswerte(t) };
  const { github, inputs } = VON_HAND(art);
  const { STAGING_ERSATZ_ADRESSE } = zugaenge;
  const secrets = Object.fromEntries(GEHEIM.map((name) => [name, zugaenge[name]]));
  const lage = { github: { ...github, sha: COMMIT, workspace: ordner }, inputs, runner: { temp: ordner }, secrets, vars: { STAGING_ERSATZ_ADRESSE } };
  const schritt = lastlaufSchritt(job);

  const messungDatei = join(ordner, "messung.json");
  writeFileSync(messungDatei, JSON.stringify(typeof messung === "function" ? messung(secrets) : messung));
  const k6Befehl = typeof k6 === "function" ? k6(secrets) : (k6 ?? [process.execPath, K6_ATTRAPPE, messungDatei]);
  const programme = join(ordner, "programme");
  mkdirSync(programme);
  const aufruf = join(ordner, "aufruf");
  const echterLauf = inShell([process.execPath, "--import", VORSPANN, join(WURZEL, LASTLAUF_BEFEHL[0]), ...k6Befehl]);
  writeFileSync(join(programme, "node"), `#!/bin/sh\nprintf '%s ' "$@" > '${aufruf}'\n${echterLauf}\nexit $?\n`, { mode: AUSFUEHRBAR });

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
    PATH: `${programme}${delimiter}${process.env.PATH}`,
  });
  const lauf = await bashSchritt(schritt, { cwd: ordner, umgebung });
  assert.deepEqual(readFileSync(aufruf, "utf8").trim().split(" "), LASTLAUF_BEFEHL);
  const kurveDatei = eigene.KURVE_DATEI && resolve(ordner, eigene.KURVE_DATEI);
  return { ...lauf, ablauf, job, lage, ordner, secrets, ergebnisDatei, kurveDatei };
}

function abgelegt({ ablauf, job, lage, ordner }, status) {
  const env = umgebungImSchritt({ ablauf, job, schritt: {} }, lage);
  const ablagen = laufendeSchritte(job, { ...lage, env }, status).filter(({ uses }) => uses?.startsWith("actions/upload-artifact@"));
  return ablagen.map(({ with: angaben }) => {
    const text = (wert) => textMitAusdruecken(wert, { ...lage, env }, status);
    const zeilen = text(angaben.path).trim().split("\n");
    return { name: text(angaben.name), ersetztFrueheres: text(angaben.overwrite) === "true", pfade: zeilen.map((zeile) => resolve(ordner, zeile.trim())) };
  });
}

function pruefeArtefakt(lauf, status, { art, dateien }) {
  const [ablage, ...weitere] = abgelegt(lauf, status);
  assert.deepEqual([ablage?.name, weitere], [`lasttest-${art}`, []]);
  assert.ok(ablage.ersetztFrueheres, "ein zweiter Versuch darf nicht am Artefakt des ersten scheitern");
  for (const datei of dateien) {
    assert.ok(existsSync(datei), `${datei} ist geschrieben`);
    assert.ok(ablage.pfade.some((ziel) => !relative(ziel, datei).startsWith("..")), `${datei} liegt im Artefakt, abgelegt wird ${ablage.pfade.join(", ")}`);
  }
}

const AUSGAENGE = [
  ["grün", "last", GUTE_MESSUNG, GRUEN, 0],
  ["rot", "kurz", { ...GUTE_MESSUNG, verloreneAnrufe: 3 }, ROT, 1],
];

for (const [ausgang, art, messung, status, code] of AUSGAENGE) {
  test(`Lasttest: endet die Art ${art} ${ausgang}, liegt am Lauf das Artefakt lasttest-${art} mit Art, Commit und allem, was im Protokoll steht`, async (t) => {
    const lauf = await fahreEchtenLastlaufSchritt(t, art, { messung });
    assert.equal(lauf.status, code, lauf.ausgabe);
    pruefeArtefakt(lauf, status, { art, dateien: [lauf.ergebnisDatei] });
    const protokoll = JSON.parse(letzteZeile(lauf.stdout));
    const { abbruch, ...datei } = lies(lauf.ergebnisDatei);
    assert.deepEqual(datei, { art, commit: COMMIT, ...protokoll });
    assert.equal(abbruch, undefined, "ein Lauf mit Urteil ist kein Abbruch");
    assert.equal(datei.urteil.gruen, code === 0);
  });
}

test("Lasttest: bricht eine Art in der Vorabprüfung ab, steht der Grund aus dem Protokoll im Artefakt und kein Urteil", async (t) => {
  const lauf = await fahreEchtenLastlaufSchritt(t, "kurz", { netz: { TEST_ANRUFE: "echt" } });
  assert.equal(lauf.status, 1, lauf.ausgabe);
  pruefeArtefakt(lauf, ROT, { art: "kurz", dateien: [lauf.ergebnisDatei] });
  const { abbruch, ...rest } = lies(lauf.ergebnisDatei);
  assert.deepEqual(rest, { art: "kurz", commit: COMMIT });
  assert.match(abbruch, /anrufe_nicht_belegt_ohne_echte_telefonie/);
  assert.ok(lauf.stderr.includes(abbruch), `im Protokoll steht: ${lauf.stderr}`);
});

test("Lasttest: wird eine Art mitten in der Messung hart beendet, nennt das Artefakt einen Abbruch und nicht das Ergebnis eines früheren Versuchs", async (t) => {
  const lauf = await fahreEchtenLastlaufSchritt(t, "kurz", {
    k6: K6_BEENDET_DEN_LAUF,
    vorher: (datei) => {
      mkdirSync(dirname(datei), { recursive: true });
      writeFileSync(datei, JSON.stringify({ art: "kurz", commit: COMMIT, ergebnis: GUTE_MESSUNG, urteil: { gruen: true, gruende: [] } }));
    },
  });
  assert.notEqual(lauf.status, 0, lauf.ausgabe);
  pruefeArtefakt(lauf, ABGEBROCHEN, { art: "kurz", dateien: [lauf.ergebnisDatei] });
  const { abbruch, ...rest } = lies(lauf.ergebnisDatei);
  assert.deepEqual(rest, { art: "kurz", commit: COMMIT });
  assert.ok(abbruch, "der Abbruch ist benannt");
});

function ohneGeheimnis({ secrets }, datei) {
  const text = readFileSync(datei, "utf8");
  for (const [name, wert] of Object.entries(secrets)) assert.ok(!text.includes(wert), `der Wert von ${name} steht öffentlich lesbar in ${datei}`);
}

test("Lasttest: im Artefakt von stress liegt auch die Kapazitätskurve, und kein Zugang steht darin, auch wenn die Messung ihn nennt", async (t) => {
  const messung = (secrets) => ({ ...GUTE_MESSUNG, routen: [{ name: `route ${Object.values(secrets).join(" ")}`, budgetMs: 1000, istMs: 2000 }] });
  const lauf = await fahreEchtenLastlaufSchritt(t, "stress", { messung });
  assert.equal(lauf.status, 1, lauf.ausgabe);
  assert.ok(lauf.kurveDatei, "der Schritt nennt mit KURVE_DATEI, wohin die Kurve kommt");
  pruefeArtefakt(lauf, ROT, { art: "stress", dateien: [lauf.ergebnisDatei, lauf.kurveDatei] });
  const [ersteStufe] = lies(lauf.kurveDatei);
  assert.equal(ersteStufe.anrufeJeMinute, 5);
  assert.match(ersteStufe.schwellen.join(), /route_ueber_budget/, "die Kurve nennt den Grund weiter");
  assert.equal(lies(lauf.ergebnisDatei).commit, COMMIT);
  ohneGeheimnis(lauf, lauf.ergebnisDatei);
  ohneGeheimnis(lauf, lauf.kurveDatei);
});

test("Lasttest: nennt ein unerwarteter Fehler die Zugänge, steht im Artefakt der Abbruch ohne sie", async (t) => {
  const lauf = await fahreEchtenLastlaufSchritt(t, "kurz", { k6: (secrets) => [`fehlt ${Object.values(secrets).join(" ")}`] });
  assert.equal(lauf.status, 1, lauf.ausgabe);
  assert.ok(lauf.stderr.includes(lauf.secrets.RENDER_API_KEY), "der Fehlertext nennt die Zugänge wirklich");
  assert.match(lies(lauf.ergebnisDatei).abbruch, /ENOENT/);
  ohneGeheimnis(lauf, lauf.ergebnisDatei);
});
