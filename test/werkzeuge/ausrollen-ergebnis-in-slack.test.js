import assert from "node:assert/strict";
import { copyFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { probeDirectory } from "../gemeinsam/umgebung.mjs";
import { ausrollenMitTestuhr, repositoryAufGithub } from "../helpers/github-fuer-ausrollen.js";
import { aufLoopback } from "../helpers/hermes-fuer-auth-probe.js";
import { ABGEBROCHEN, bashSchritt, GRUEN, laufendeSchritte, ROT, runnerUmgebung, umgebungVon, workflow } from "../helpers/workflow-ausdruck.js";

const ZEITGRENZE = Object.freeze({ timeout: 60_000 });
const NIE = Infinity;
const WURZEL = join(import.meta.dirname, "../..");
const [JOB] = Object.values(workflow("ausrollen.yml").jobs);
const AUSROLLEN = JOB.steps.find(({ run }) => /deploy-weg\.mjs ausrollen\s/.test(run ?? ""));
const VOM_RUNNER = Object.freeze({ GITHUB_SERVER_URL: "https://github.com", GITHUB_REPOSITORY: "o/r", GITHUB_RUN_ID: "78" });
const GITHUB = Object.freeze({ event_name: "workflow_dispatch", ref: "refs/heads/master", server_url: "https://github.com", repository: "o/r", run_id: "78" });
const LAUF = "Lauf: https://github.com/o/r/actions/runs/78";
const NICHTS_GEAENDERT = "Nicht ausgerollt, in der Produktion hat sich nichts geändert.";
const SERVER_GESCHEITERT = "Nicht ausgerollt: Der Server ist nicht als live bestätigt, die Website blieb unberührt.";
const SERVER_UNKLAR = "Unklar, ob ausgerollt: Der Server kann noch live gehen oder schon live sein, bitte bei Render nachsehen. Die Website blieb unberührt.";
const NUR_SERVER = "Nur der Server ist ausgerollt, die Website ist nicht als live bestätigt.";

function leseText(typ, roh) {
  return typ?.startsWith("application/json") ? JSON.parse(roh).text : undefined;
}

async function slackKanal(t, antwortet = 200) {
  const nachrichten = [];
  const adresse = await aufLoopback(t, async (anfrage, antwort) => {
    const stuecke = [];
    for await (const stueck of anfrage) stuecke.push(stueck);
    const text = leseText(anfrage.headers["content-type"], Buffer.concat(stuecke).toString());
    nachrichten.push(text ?? "von Slack abgelehnt: kein JSON mit text");
    if (antwortet === "gar nicht") return antwort.destroy();
    return antwort.writeHead(antwortet).end();
  });
  return { adresse, nachrichten };
}

function ausgabenLesen(datei) {
  const zeilen = readFileSync(datei, "utf8").split("\n").filter(Boolean);
  return Object.fromEntries(zeilen.map((zeile) => [zeile.slice(0, zeile.indexOf("=")), zeile.slice(zeile.indexOf("=") + 1)]));
}

async function restDesAblaufs({ ausgaben = {}, status, slackAdresse = "", ordner = WURZEL }) {
  const kontext = { github: GITHUB, steps: { [AUSROLLEN.id]: { outputs: ausgaben } }, secrets: { SLACK_ALERT_URL: slackAdresse } };
  const enden = [];
  for (const schritt of laufendeSchritte(JOB, kontext, status).filter((einer) => einer.run && einer !== AUSROLLEN)) {
    const umgebung = runnerUmgebung({ ...VOM_RUNNER, ...umgebungVon(schritt, kontext, status) });
    const ende = await bashSchritt(schritt, { cwd: ordner, umgebung });
    enden.push({ rot: ende.status !== 0 && schritt["continue-on-error"] !== true, protokoll: ende.ausgabe });
  }
  return { rot: enden.some(({ rot }) => rot), protokoll: enden.map(({ protokoll }) => protokoll).join("\n") };
}

async function nachrichtenZumAusrollen(t, { abbruchBeiAuftragAn, eingabe, ...welt }) {
  const github = repositoryAufGithub(t);
  const live = github.stand();
  const commit = github.commit();
  const ordner = probeDirectory(t, { ausgaben: "", "ausgaben-beim-abbruch": "" });
  const datei = join(ordner, "ausgaben");
  const beimAbbruch = join(ordner, "ausgaben-beim-abbruch");
  const beiAuftrag = (dienst) => dienst === abbruchBeiAuftragAn && copyFileSync(datei, beimAbbruch);
  const { gruen } = await ausrollenMitTestuhr(t, { github, live, commit: eingabe ?? commit, laeufe: [{ commit, art: "gruen" }], zusatz: { GITHUB_OUTPUT: datei }, beiAuftrag, ...welt });
  const ende = gruen ? GRUEN : ROT;
  const { adresse, nachrichten } = await slackKanal(t);
  const abgebrochen = abbruchBeiAuftragAn !== undefined;
  await restDesAblaufs({ ausgaben: ausgabenLesen(abgebrochen ? beimAbbruch : datei), status: abgebrochen ? ABGEBROCHEN : ende, slackAdresse: adresse });
  return { commit, nachrichten };
}

for (const [fall, welt, aussage] of [
  ["Server und Website live sind und die Prüfung in Ordnung ist", {}, "Ausgerollt. Prüfung in Ordnung."],
  ["der Commit abgelehnt wird, weil ihn kein Staging-Lauf geprüft hat", { laeufe: [] }, NICHTS_GEAENDERT],
  ["der Deploy des Servers scheitert", { auftrag: { endet: "build_failed" } }, SERVER_GESCHEITERT],
  ["Render den Auftrag für den Server ablehnt", { auftrag: { antwort: "abgelehnt" } }, SERVER_GESCHEITERT],
  ["der Deploy des Servers zu lange dauert und Render ihn auf Wunsch abbricht", { auftrag: { fertigNachMinuten: NIE } }, SERVER_GESCHEITERT],
  ["der Deploy des Servers zu lange dauert und Render den Abbruch nicht annimmt", { auftrag: { fertigNachMinuten: NIE, abbruchAntwort: "409" } }, SERVER_UNKLAR],
  ["der Deploy des Servers live geht, kurz bevor Render den Abbruch beantwortet", { auftrag: { fertigNachMinuten: NIE, abbruchAntwort: "200, Deploy schon live" } }, SERVER_UNKLAR],
  ["der Deploy des Servers bei Render nie auftaucht", { auftrag: { antwort: "202 ohne Inhalt", sichtbarNachMinuten: NIE, fertigNachMinuten: NIE } }, SERVER_UNKLAR],
  ["die Produktion den Commit nicht meldet, obwohl Render live ist", { auftrag: { gemeldetNachMinuten: NIE } }, SERVER_UNKLAR],
  ["der Deploy der Website scheitert", { website: { endet: "build_failed" } }, `${NUR_SERVER} Prüfung in Ordnung.`],
  ["die Produktion bei der Prüfung nur den alten Commit meldet", { alteInstanzMinuten: NIE }, "Ausgerollt. Prüfung nicht abgeschlossen."],
  ["die Prüfung an der Ratengrenze der Produktion abbricht", { abweichend: { "GET /api/state": 429 } }, "Ausgerollt. Prüfung nicht abgeschlossen."],
  ["GitHub den Lauf abbricht, während der Server beauftragt wird", { abbruchBeiAuftragAn: "Hermes" }, SERVER_UNKLAR],
  ["GitHub den Lauf abbricht, während die Website beauftragt wird", { abbruchBeiAuftragAn: "hermes-web" }, `${NUR_SERVER} Prüfung nicht abgeschlossen.`],
]) {
  test(`In Slack steht genau eine Nachricht mit Ergebnis, Commit und Lauf, wenn ${fall}`, ZEITGRENZE, async (t) => {
    const { commit, nachrichten } = await nachrichtenZumAusrollen(t, welt);
    assert.deepEqual(nachrichten, [[aussage, `Commit: ${commit}`, LAUF].join("\n")]);
  });
}

test("Die Nachricht in Slack nennt jede Adresse, die in der Produktion falsch antwortet, auch POST /mcp", ZEITGRENZE, async (t) => {
  const { nachrichten } = await nachrichtenZumAusrollen(t, { abweichend: { "GET /api/state": 200, "GET /api/plans": 500 }, werkzeugliste: 200 });
  assert.equal(nachrichten.length, 1, "Anzahl der Nachrichten");
  const [ergebnis, ...zeilen] = nachrichten[0].split("\n");
  assert.equal(ergebnis, "Ausgerollt. Die Prüfung fand Abweichungen:");
  const adressen = zeilen.filter((zeile) => zeile.startsWith("- ")).map((zeile) => zeile.split(" ").slice(1, 3).join(" "));
  assert.deepEqual(adressen.sort(), ["GET /api/plans", "GET /api/state", "POST /mcp"]);
});

test("Bricht die Prüfung an der Ratengrenze ab und antwortet auch POST /mcp falsch, steht beides in Slack", ZEITGRENZE, async (t) => {
  const { commit, nachrichten } = await nachrichtenZumAusrollen(t, { abweichend: { "GET /api/state": 429 }, werkzeugliste: 429 });
  const zeilen = [
    "Ausgerollt. Prüfung nicht abgeschlossen, bisher mit Abweichungen:",
    "- POST /mcp tools/list ohne Anmeldung: HTTP 429, erwartet 401",
    `Commit: ${commit}`,
    LAUF,
  ];
  assert.deepEqual(nachrichten, [zeilen.join("\n")]);
});

test("Bleibt das Feld für den Commit leer, nennt die Nachricht in Slack den gewählten Commit", ZEITGRENZE, async (t) => {
  const { commit, nachrichten } = await nachrichtenZumAusrollen(t, { eingabe: "" });
  assert.deepEqual(nachrichten, [["Ausgerollt. Prüfung in Ordnung.", `Commit: ${commit}`, LAUF].join("\n")]);
});

test("Scheitert schon das Holen des Codes, steht in Slack, dass sich in der Produktion nichts geändert hat", ZEITGRENZE, async (t) => {
  const { adresse, nachrichten } = await slackKanal(t);
  await restDesAblaufs({ status: ROT, slackAdresse: adresse, ordner: probeDirectory(t, {}) });
  assert.equal(nachrichten.length, 1, "Anzahl der Nachrichten");
  const zeilen = nachrichten[0].split("\n");
  assert.equal(zeilen[0], NICHTS_GEAENDERT);
  assert.match(nachrichten[0], /^Commit: \S/m);
  assert.equal(zeilen.at(-1), LAUF);
});

for (const [fall, antwortet, meldung] of [
  ["Slack mit 500 antwortet", 500, /Slack: nicht zugestellt \(HTTP 500\)/],
  ["Slack gar nicht antwortet", "gar nicht", /Slack: nicht zugestellt \(HTTP 0\)/],
  ["die Adresse von Slack fehlt", undefined, /Slack: übersprungen \(SLACK_ALERT_URL fehlt\)/],
]) {
  test(`Ein grünes Ausrollen bleibt grün, und das Protokoll nennt den Grund, wenn ${fall}`, ZEITGRENZE, async (t) => {
    const slackAdresse = antwortet === undefined ? "" : (await slackKanal(t, antwortet)).adresse;
    const { rot, protokoll } = await restDesAblaufs({ status: GRUEN, slackAdresse });
    assert.match(protokoll, meldung);
    assert.equal(rot, false, protokoll);
  });
}

test("Ein rotes Ausrollen macht den ganzen Lauf rot, auch wenn die Nachricht in Slack ankommt", () => {
  assert.notEqual(AUSROLLEN["continue-on-error"], true);
});
