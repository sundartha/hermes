import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { DEPLOY_WEG_GITHUB_TOKEN, NACHKONTROLLE_LAUF_TOKEN } from "../gemeinsam/erfundene-geheimnisse.js";

const EXIT_ROT = 1;
const COMMIT = "b".repeat(40);
const PRODUKTION = "a".repeat(40);
const HOERTEST_AUFRUF =
  "hoertest --anlass nachtlauf|probe|staginglauf [--seit <zeit>] [--grund <grund>] --commit <sha> --teile <namen>";
const server = [];
const laeufe = [];

after(() => {
  for (const eintrag of server) eintrag.close();
});

function aufruftextEintraege() {
  const lauf = spawnSync(process.execPath, ["tools/deploy-weg.mjs", "unbekannt"], {
    encoding: "utf8",
  });
  const zeile = lauf.stdout.split("\n").find((text) => text.startsWith("Aufruf:"));
  return zeile.replace("Aufruf: node tools/deploy-weg.mjs ", "").split(" | ");
}

test("Aufruftext nennt nur Befehle, die deploy-weg wirklich kennt", () => {
  const befehle = aufruftextEintraege().map((teil) => teil.split(" ")[0]);
  assert.deepEqual(
    befehle,
    ["staging", "hoertest", "zurueckrollen", "anrufpause", "heartbeat", "pruefung"],
    "der Aufruftext nennt die gelöschten Befehle entscheiden, deploy und nachkontrolle nicht mehr",
  );
});

test("Aufruftext nennt hoertest mit Pflicht-Anlass", () => {
  const hoertest = aufruftextEintraege().find((teil) => teil.startsWith("hoertest "));
  assert.equal(hoertest, HOERTEST_AUFRUF, "hoertest steht im Aufruftext mit Pflicht-Argument --anlass");
});

async function zaehlendeAttrappe() {
  const aufrufe = [];
  const attrappe = createServer((anfrage, rueckgabe) => {
    aufrufe.push(`${anfrage.method} ${anfrage.url}`);
    for (const lauf of laeufe) lauf.kill();
    rueckgabe.writeHead(500, { "content-type": "application/json" });
    rueckgabe.end("{}");
  });
  await new Promise((fertig) => attrappe.listen(0, "127.0.0.1", fertig));
  server.push(attrappe);
  return { adresse: `http://127.0.0.1:${attrappe.address().port}`, aufrufe };
}

async function befehlAufrufen(adresse, argumente) {
  const ereignisPfad = join(mkdtempSync(join(tmpdir(), "entscheiden-entfaellt-")), "ereignis.json");
  writeFileSync(ereignisPfad, JSON.stringify({ inputs: {} }));
  const lauf = spawn(process.execPath, ["tools/deploy-weg.mjs", ...argumente], {
    env: {
      PATH: process.env.PATH,
      GITHUB_TOKEN: DEPLOY_WEG_GITHUB_TOKEN,
      GITHUB_REPOSITORY: "sundartha/hermes",
      GITHUB_API_URL: adresse,
      GITHUB_EVENT_NAME: "workflow_dispatch",
      GITHUB_EVENT_PATH: ereignisPfad,
      PRODUKTION_URL: adresse,
      RENDER_API_URL: adresse,
      RENDER_API_KEY: NACHKONTROLLE_LAUF_TOKEN,
      RENDER_SERVICE_ID: "srv-1",
      HERMES_DEPLOY_TOKEN: NACHKONTROLLE_LAUF_TOKEN,
    },
  });
  laeufe.push(lauf);
  const zeilen = [];
  lauf.stdout.on("data", (stueck) => zeilen.push(...stueck.toString().split("\n")));
  lauf.stderr.on("data", (stueck) => zeilen.push(...stueck.toString().split("\n")));
  const exit = await new Promise((fertig) => lauf.on("close", fertig));
  return { exit, zeilen: zeilen.filter((zeile) => zeile !== "") };
}

test("entscheiden wird wie ein unbekannter Befehl abgelehnt, ohne Netzaufruf", async () => {
  const attrappe = await zaehlendeAttrappe();
  const { exit, zeilen } = await befehlAufrufen(attrappe.adresse, ["entscheiden"]);
  assert.deepEqual(attrappe.aufrufe, [], "der abgelehnte Befehl entscheiden ruft weder GitHub noch die Produktion auf");
  assert.ok(
    zeilen.some((zeile) => zeile.startsWith("Aufruf: node tools/deploy-weg.mjs ")),
    "entscheiden wird mit dem Aufruftext abgelehnt",
  );
  assert.equal(exit, EXIT_ROT);
});

test("deploy wird wie ein unbekannter Befehl abgelehnt, ohne Netzaufruf", async () => {
  const attrappe = await zaehlendeAttrappe();
  const { exit, zeilen } = await befehlAufrufen(attrappe.adresse, [
    "deploy",
    "--commit",
    COMMIT,
    "--produktion",
    PRODUKTION,
  ]);
  assert.deepEqual(attrappe.aufrufe, [], "der abgelehnte Befehl deploy ruft weder Render noch die Produktion auf");
  assert.ok(
    zeilen.some((zeile) => zeile.startsWith("Aufruf: node tools/deploy-weg.mjs ")),
    "deploy wird mit dem Aufruftext abgelehnt",
  );
  assert.equal(exit, EXIT_ROT);
});

test("nachkontrolle wird wie ein unbekannter Befehl abgelehnt, ohne Netzaufruf", async () => {
  const attrappe = await zaehlendeAttrappe();
  const { exit, zeilen } = await befehlAufrufen(attrappe.adresse, ["nachkontrolle", "--commit", COMMIT]);
  assert.deepEqual(attrappe.aufrufe, [], "der abgelehnte Befehl nachkontrolle ruft weder GitHub noch die Produktion auf");
  assert.ok(
    zeilen.some((zeile) => zeile.startsWith("Aufruf: node tools/deploy-weg.mjs ")),
    "nachkontrolle wird mit dem Aufruftext abgelehnt",
  );
  assert.equal(exit, EXIT_ROT);
});
