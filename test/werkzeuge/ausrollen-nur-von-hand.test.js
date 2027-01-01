import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { ausgabeAnlegen } from "../../tools/deploy-weg/ausgabe.mjs";
import { einstellungenLesen } from "../../tools/deploy-weg/einstellungen.mjs";
import { NACHKONTROLLE_LAUF_TOKEN, RENDER_SCHLUESSEL_BEISPIEL } from "../gemeinsam/erfundene-geheimnisse.js";
import { probeDirectory } from "../gemeinsam/umgebung.mjs";
import { bashSchritt, brichtAb, gruppe, laeuft, runnerUmgebung, umgebungVon, workflow } from "../helpers/workflow-ausdruck.js";

const COMMIT = "a".repeat(40);
const DATEI = "ausrollen.yml";
const START = Object.freeze({
  event_name: "workflow_dispatch",
  actor: "Antonio20045",
  triggering_actor: "jonas986",
  ref: "refs/heads/master",
  repository: "o/r",
  token: NACHKONTROLLE_LAUF_TOKEN,
});

function ablauf() {
  assert.ok(existsSync(resolve(import.meta.dirname, "../../.github/workflows", DATEI)), `der Ablauf .github/workflows/${DATEI} fehlt`);
  const datei = workflow(DATEI);
  const ausrollend = Object.values(datei.jobs).flatMap((job) => job.steps.filter(({ run }) => /deploy-weg\.mjs ausrollen\s/.test(run ?? "")).map((schritt) => ({ job, schritt })));
  assert.equal(ausrollend.length, 1, "ausgerollt wird in genau einem Schritt eines Jobs");
  return { datei, ...ausrollend[0] };
}

function startet(abweichung) {
  return laeuft(ablauf().job.if, { github: { ...START, ...abweichung }, inputs: { commit: COMMIT } });
}

async function schrittMitEingaben(t, inputs) {
  const { schritt } = ablauf();
  const ordner = probeDirectory(t, {});
  const attrappe = `node() { "${process.execPath}" -e 'console.log(JSON.stringify({ argumente: process.argv.slice(1), umgebung: process.env }))' -- "$@"; }\n`;
  const umgebung = runnerUmgebung(umgebungVon(schritt, { github: START, inputs, secrets: { RENDER_API_KEY: RENDER_SCHLUESSEL_BEISPIEL, GITHUB_TOKEN: NACHKONTROLLE_LAUF_TOKEN } }));
  const lauf = await bashSchritt({ ...schritt, run: attrappe + schritt.run }, { cwd: ordner, umgebung });
  assert.equal(lauf.status, 0, lauf.ausgabe);
  return JSON.parse(lauf.stdout);
}

test("Ausrollen startet nur von Hand, nie durch einen Merge oder einen Zeitplan", () => {
  assert.deepEqual(Object.keys(ablauf().datei.on), ["workflow_dispatch"]);
});

for (const [wer, akteure] of [
  ["Antonio20045 startet und jonas986 erneut startet", {}],
  ["jonas986 startet und Antonio20045 erneut startet", { actor: "jonas986", triggering_actor: "Antonio20045" }],
]) {
  test(`Ausrollen läuft auf master, wenn ${wer}`, () => {
    assert.equal(startet(akteure), true);
  });
}

for (const [wer, abweichung] of [
  ["jemand anderes den Lauf ausgelöst hat", { actor: "fremd" }],
  ["jemand anderes den Lauf eines Betreibers erneut startet", { triggering_actor: "fremd" }],
  ["der Lauf auf einem anderen Zweig startet", { ref: "refs/heads/probe" }],
]) {
  test(`Ausrollen läuft nicht, wenn ${wer}`, () => {
    assert.equal(startet(abweichung), false);
  });
}

test("Ausrollen bekommt seine Geheimnisse nur in der Umgebung produktion und darf auf GitHub nur lesen", () => {
  const { job } = ablauf();
  assert.equal(job.environment, "produktion");
  assert.deepEqual(job.permissions, { contents: "read", actions: "read" });
});

test("Ein zweites Ausrollen wartet auf das laufende und bricht es nicht ab, auch mit einem anderen Commit und einem anderen Betreiber", () => {
  const { datei, job } = ablauf();
  const riegel = job.concurrency ?? datei.concurrency;
  const zweiter = { github: { ...START, actor: "jonas986", run_id: "2" }, inputs: { commit: "b".repeat(40) } };
  assert.equal(gruppe(riegel, { github: { ...START, run_id: "1" }, inputs: { commit: COMMIT } }), gruppe(riegel, zweiter));
  assert.equal(brichtAb(riegel, zweiter), false);
});

test("GitHub beendet das Ausrollen nicht, bevor Server und Website ihre volle Wartezeit hatten und ein hängender Deploy abgebrochen ist", () => {
  const { job, schritt } = ablauf();
  assert.deepEqual({ schritt: schritt["timeout-minutes"], job: job["timeout-minutes"] }, { schritt: 110, job: 120 });
});

test("Ausrollen holt die ganze Geschichte von master, damit es die Migrationen seit dem Live-Stand lesen kann", () => {
  const checkout = ablauf().job.steps.find(({ uses }) => uses?.startsWith("actions/checkout@"));
  assert.equal(checkout.with["fetch-depth"], 0);
});

test("Der Ablauf rollt den eingegebenen Commit in die echte Produktion aus und hat dafür alle Angaben", async (t) => {
  const { argumente, umgebung } = await schrittMitEingaben(t, { commit: COMMIT, loeschen_bestaetigt: false });
  assert.deepEqual(argumente, ["tools/deploy-weg.mjs", "ausrollen", "--commit", COMMIT]);
  const zeilen = [];
  const vomRunner = { GITHUB_REPOSITORY: "o/r" };
  const einstellungen = einstellungenLesen("ausrollen", { ...vomRunner, ...umgebung }, ausgabeAnlegen((zeile) => zeilen.push(zeile)));
  assert.equal(einstellungen.produktionUrl, "https://app.sundartha.com", zeilen.join("\n"));
});

test("Das Feld für den Commit darf leer bleiben und kommt dann leer an", async (t) => {
  const { inputs } = ablauf().datei.on.workflow_dispatch;
  const { argumente } = await schrittMitEingaben(t, { commit: "", loeschen_bestaetigt: false });
  assert.deepEqual(argumente, ["tools/deploy-weg.mjs", "ausrollen", "--commit", ""]);
  assert.equal(inputs.commit.required ?? false, false, "GitHub verlangt einen Commit, bevor der Ablauf starten kann");
});

for (const angekreuzt of [true, false]) {
  test(`Die Löschung gilt ${angekreuzt ? "als bestätigt, wenn das Feld angekreuzt ist" : "nicht als bestätigt, wenn das Feld leer bleibt"}`, async (t) => {
    const { umgebung } = await schrittMitEingaben(t, { commit: COMMIT, loeschen_bestaetigt: angekreuzt });
    assert.equal(umgebung.LOESCHEN_BESTAETIGT, String(angekreuzt));
  });
}

test("Das Feld für die Löschung ist ein Häkchen, das anfangs nicht gesetzt ist", () => {
  const { inputs } = ablauf().datei.on.workflow_dispatch;
  const { type, default: anfangs } = inputs.loeschen_bestaetigt;
  assert.deepEqual({ type, anfangs }, { type: "boolean", anfangs: false });
});

test("Ein Befehl im Eingabefeld für den Commit wird nicht ausgeführt, sondern kommt als Text an", async (t) => {
  const eingabe = '"; echo eingeschleust; echo "$(id)';
  const { argumente } = await schrittMitEingaben(t, { commit: eingabe, loeschen_bestaetigt: false });
  assert.deepEqual(argumente, ["tools/deploy-weg.mjs", "ausrollen", "--commit", eingabe]);
});
