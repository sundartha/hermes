import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, symlinkSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { PROBE_STAGING_TEST_TOKEN } from "../gemeinsam/erfundene-geheimnisse.js";
import { anruferBauen } from "../../scripts/anruf-probe/anrufer.mjs";
import { GRUEN, ROT, bashSchritt, laeuft, laufendeSchritte, runnerUmgebung, umgebungVon, workflow } from "../helpers/workflow-ausdruck.js";

const WORKFLOW = workflow("staging.yml");
const STAGING_JOB = WORKFLOW.jobs.staging;
const MODUL = fileURLToPath(new URL("../helpers/anruf-probe-anrufer.mjs", import.meta.url));
const BASIS = "https://hermes-staging-erpv.onrender.com";
const ZIEL = "+12722205602";
const COMMIT = "d".repeat(40);
const GUT = {
  annahmeSekunden: 4,
  begruessung: "Guten Tag, hier spricht ein KI-Assistent im Auftrag von Probe GmbH. Das Gespräch wird für meinen Auftraggeber zusammengefasst.",
  sprache: "de",
  auftraggeber: "Probe GmbH",
  dauerSekunden: 30,
  status: "completed",
};

function aufrufen({ umgebung = {}, argumente = [], fall = {} } = {}) {
  const env = {
    PATH: process.env.PATH,
    GITHUB_SHA: COMMIT,
    STAGING_URL: BASIS,
    STAGING_PROBE_ZIEL: ZIEL,
    STAGING_PROBE_TOKEN: PROBE_STAGING_TEST_TOKEN,
    STAGING_PROBE_AUFTRAGGEBER: "Probe GmbH",
    STAGING_PROBE_VORNAME: "Anna",
    SLACK_ALERT_URL: "http://127.0.0.1:1/x",
    PROBE_ANRUFER_MODUL: MODUL,
    PROBE_FALL: JSON.stringify({ eigeneNummer: ZIEL, stand: { erstversuche: 0, anrufe: 0 }, messungen: [GUT], ...fall }),
    ...umgebung,
  };
  const kind = spawn("node", ["scripts/anruf-probe/probe.mjs", ...argumente], { env });
  let ausgabe = "";
  kind.stdout.on("data", (stueck) => (ausgabe += stueck));
  kind.stderr.on("data", (stueck) => (ausgabe += stueck));
  return new Promise((fertig) => kind.on("close", (code) => fertig({ code, ausgabe })));
}

function stagingSchritt(anfang) {
  const gefunden = STAGING_JOB.steps.find((eintrag) => String(eintrag.name).startsWith(anfang));
  assert.ok(gefunden, `Schritt ${anfang} fehlt im Job staging`);
  return gefunden;
}

const VORSCHRITTE = { gruen: GRUEN, rot: ROT };

const PROBE_TABELLE = [
  { ereignis: "push", eingaben: {}, vorher: "gruen", probe: false, auflegen: false },
  { ereignis: "push", eingaben: {}, vorher: "rot", probe: false, auflegen: false },
  { ereignis: "push", eingaben: { absichtlich_rot: true }, vorher: "rot", probe: false, auflegen: false },
  { ereignis: "schedule", eingaben: {}, vorher: "gruen", probe: true, auflegen: true },
  { ereignis: "schedule", eingaben: {}, vorher: "rot", probe: false, auflegen: true },
  { ereignis: "workflow_dispatch", eingaben: { alarmprobe: false, absichtlich_rot: false }, vorher: "gruen", probe: true, auflegen: true },
  { ereignis: "workflow_dispatch", eingaben: { alarmprobe: false, absichtlich_rot: false }, vorher: "rot", probe: false, auflegen: true },
  { ereignis: "workflow_dispatch", eingaben: { alarmprobe: false, absichtlich_rot: true }, vorher: "rot", probe: true, auflegen: true },
  { ereignis: "workflow_dispatch", eingaben: { alarmprobe: true, absichtlich_rot: false }, vorher: "gruen", probe: false, auflegen: false },
];

for (const zeile of PROBE_TABELLE) {
  test(`Probe-Schritte bei ${zeile.ereignis} mit ${JSON.stringify(zeile.eingaben)} nach ${zeile.vorher}em Vorschritt: Anrufprobe ${zeile.probe ? "läuft" : "läuft nicht"}, Auflegen ${zeile.auflegen ? "läuft" : "läuft nicht"}`, () => {
    const kontext = { github: { event_name: zeile.ereignis }, inputs: zeile.eingaben };
    const status = VORSCHRITTE[zeile.vorher];
    assert.equal(laeuft(stagingSchritt("Anrufprobe").if, kontext, status), zeile.probe, "Schritt Anrufprobe");
    assert.equal(laeuft(stagingSchritt("Offene Probe-Anrufe beenden").if, kontext, status), zeile.auflegen, "Schritt Offene Probe-Anrufe beenden");
  });
}

test("Push-Lauf: kein Schritt des Staging-Jobs ruft probe.mjs auf, auch nicht nach einem roten Vorschritt", () => {
  for (const status of [GRUEN, ROT]) {
    const probeSchritte = laufendeSchritte(STAGING_JOB, { github: { event_name: "push" }, inputs: {} }, status)
      .filter((eintrag) => String(eintrag.run ?? "").includes("scripts/anruf-probe/probe.mjs"))
      .map((eintrag) => eintrag.name);
    assert.deepEqual(probeSchritte, []);
  }
});

test("Nachtlauf: das Auflegen kommt nach der Anrufprobe", () => {
  const befehle = laufendeSchritte(STAGING_JOB, { github: { event_name: "schedule" }, inputs: {} }).map((eintrag) => eintrag.run);
  const probe = befehle.indexOf(stagingSchritt("Anrufprobe").run);
  const auflegen = befehle.indexOf(stagingSchritt("Offene Probe-Anrufe beenden").run);
  assert.ok(probe >= 0 && auflegen > probe, `Anrufprobe an Stelle ${probe}, Auflegen an Stelle ${auflegen}`);
});

test("Nachtlauf: es gibt genau einen Zeitplan, also höchstens eine geplante Anrufprobe je Nacht", () => {
  const zeitplaene = WORKFLOW.on.schedule.map(({ cron }) => cron);
  assert.equal(zeitplaene.length, 1);
  assert.match(zeitplaene[0], /^\d+ \d+ \* \* \*$/);
});

test("Eine rote Anrufprobe macht den Staging-Job und den Lauf rot", () => {
  assert.ok(!stagingSchritt("Anrufprobe")["continue-on-error"]);
  assert.ok(!STAGING_JOB["continue-on-error"]);
});

async function empfaenger(t) {
  const empfangen = [];
  const dienst = createServer(async (anfrage, rueckgabe) => {
    const teile = [];
    for await (const teil of anfrage) teile.push(teil);
    if (anfrage.method !== "GET") empfangen.push(Buffer.concat(teile).toString());
    rueckgabe.writeHead(anfrage.method === "GET" ? 200 : 201, { "content-type": "application/json" });
    rueckgabe.end(anfrage.method === "GET" ? "[]" : JSON.stringify({ number: 7 }));
  });
  await new Promise((fertig) => dienst.listen(0, "127.0.0.1", fertig));
  t.after(() => dienst.close());
  return { empfangen, adresse: `http://127.0.0.1:${dienst.address().port}` };
}

function arbeitsordnerMitErsatzAnrufer() {
  const ordner = mkdtempSync(join(tmpdir(), "probe-schritt-"));
  const anrufer = join(ordner, "scripts/anruf-probe/anrufer.mjs");
  mkdirSync(dirname(anrufer), { recursive: true });
  symlinkSync(MODUL, anrufer);
  return ordner;
}

async function schrittAusfuehren(t, name, eingaben = {}) {
  const [slack, betterStack, github] = await Promise.all([empfaenger(t), empfaenger(t), empfaenger(t)]);
  const kontext = {
    github: { event_name: "workflow_dispatch", workspace: arbeitsordnerMitErsatzAnrufer(), token: "t" },
    inputs: { alarmprobe: false, absichtlich_rot: false, ...eingaben },
    secrets: { STAGING_PROBE_TOKEN: PROBE_STAGING_TEST_TOKEN, SLACK_ALERT_URL: slack.adresse, BETTER_STACK_ALERT_URL: betterStack.adresse },
    vars: { STAGING_PROBE_ZIEL: ZIEL, STAGING_PROBE_AUFTRAGGEBER: "Probe GmbH", STAGING_PROBE_VORNAME: "Anna" },
  };
  const schritt = stagingSchritt(name);
  const umgebung = runnerUmgebung({
    GITHUB_EVENT_NAME: "workflow_dispatch",
    GITHUB_SHA: COMMIT,
    GITHUB_REPOSITORY: "sundartha/hermes",
    GITHUB_RUN_ID: "88",
    GITHUB_API_URL: github.adresse,
    PROBE_FALL: JSON.stringify({ eigeneNummer: ZIEL, stand: { erstversuche: 0, anrufe: 0 }, messungen: [GUT], offene: 2 }),
    ...umgebungVon(schritt, kontext),
  });
  const { status, ausgabe } = await bashSchritt(schritt, { umgebung });
  return { status, ausgabe, slack: slack.empfangen, betterStack: betterStack.empfangen, github: github.empfangen };
}

test("Schritt Anrufprobe: mit den Werten aus dem Workflow wird einmal angerufen, grün und ohne Alarm", async (t) => {
  const { status, ausgabe, slack, betterStack, github } = await schrittAusfuehren(t, "Anrufprobe");
  assert.equal(status, 0, ausgabe);
  assert.deepEqual(ausgabe.match(/^ANRUF \d+$/gm), ["ANRUF 1"]);
  assert.match(ausgabe, /^Probe grün$/m);
  assert.deepEqual([slack, betterStack, github], [[], [], []]);
});

test("Schritt Anrufprobe mit absichtlich_rot: rot ohne Anruf, Alarm an Slack, Better Stack und als Issue", async (t) => {
  const { status, ausgabe, slack, betterStack, github } = await schrittAusfuehren(t, "Anrufprobe", { absichtlich_rot: true });
  assert.equal(status, 1, ausgabe);
  assert.doesNotMatch(ausgabe, /^ANRUF/m);
  for (const [weg, empfangen] of Object.entries({ slack, betterStack, github })) {
    assert.equal(empfangen.length, 1, `${weg}: ${ausgabe}`);
    assert.match(empfangen[0], /Staging-Anrufprobe rot/, weg);
  }
});

test("Schritt Offene Probe-Anrufe beenden: mit den Werten aus dem Workflow werden offene Anrufe beendet", async (t) => {
  const { status, ausgabe } = await schrittAusfuehren(t, "Offene Probe-Anrufe beenden");
  assert.equal(status, 0, ausgabe);
  assert.match(ausgabe, /^probe_aufgelegt_2$/m);
});

test("Der Telnyx-Schlüssel der Probe steht nicht im Staging-Workflow", () => {
  assert.ok(!JSON.stringify(WORKFLOW).includes("STAGING_PROBE_TELNYX_KEY"));
});

test("Anrufer: offene Probe-Anrufe an das Ziel werden abgebrochen, fremde und beendete nicht", async () => {
  const abgebrochen = [];
  const calls = [
    { id: "a", direction: "outbound", counterparty: ZIEL, status: "in_progress" },
    { id: "b", direction: "outbound", counterparty: ZIEL, status: "completed" },
    { id: "c", direction: "outbound", counterparty: "+4930555000100", status: "in_progress" },
    { id: "d", direction: "inbound", counterparty: ZIEL, status: "in_progress" },
    { id: "e", direction: "outbound", counterparty: ZIEL, status: "dialing" },
  ];
  const abfrage = async (_url, optionen) => {
    const { name, arguments: argumente } = JSON.parse(optionen.body).params;
    if (name === "cancel_call") abgebrochen.push(argumente.call_id);
    const ergebnis =
      name === "list_calls"
        ? { structuredContent: { calls } }
        : { content: [{ type: "text", text: JSON.stringify({ call_id: argumente.call_id, status: "cancelled" }) }] };
    const rpc = { jsonrpc: "2.0", id: 1, result: ergebnis };
    return { ok: true, status: 200, text: async () => JSON.stringify(rpc) };
  };
  const anrufer = anruferBauen({ basis: BASIS, token: PROBE_STAGING_TEST_TOKEN, ziel: ZIEL, abfrage });
  assert.equal(await anrufer.offeneBeenden(), 2);
  assert.deepEqual(abgebrochen, ["a", "e"]);
});

test("auflegen: beendet offene Anrufe nur nach dem Zielschloss", async () => {
  const frei = await aufrufen({ argumente: ["auflegen"], fall: { offene: 2 } });
  assert.equal(frei.code, 0);
  assert.match(frei.ausgabe, /AUFGELEGT/);
  assert.match(frei.ausgabe, /probe_aufgelegt_2/);
  assert.ok(!frei.ausgabe.includes("ANRUF"));
  for (const umgebung of [{ STAGING_URL: "https://hermes.example.com" }]) {
    const gesperrt = await aufrufen({ argumente: ["auflegen"], umgebung });
    assert.equal(gesperrt.code, 1);
    assert.match(gesperrt.ausgabe, /probe_ziel_unerlaubt/);
    assert.ok(!gesperrt.ausgabe.includes("AUFGELEGT"));
  }
  const andereNummer = await aufrufen({ argumente: ["auflegen"], fall: { eigeneNummer: "+4930555000100" } });
  assert.equal(andereNummer.code, 1);
  assert.ok(!andereNummer.ausgabe.includes("AUFGELEGT"));
});

test("auflegen ohne Zielnummer: übersprungen und grün, nichts beendet", async () => {
  const ergebnis = await aufrufen({ argumente: ["auflegen"], umgebung: { STAGING_PROBE_ZIEL: "" } });
  assert.equal(ergebnis.code, 0);
  assert.match(ergebnis.ausgabe, /probe_uebersprungen_staging_probe_ziel_fehlt/);
  assert.ok(!ergebnis.ausgabe.includes("AUFGELEGT"));
});

test("Ohne Probe-Schlüssel von Telnyx: Probe läuft, ein Anruf, grün", async () => {
  const ergebnis = await aufrufen();
  assert.equal(ergebnis.code, 0);
  assert.match(ergebnis.ausgabe, /ANRUF 1/);
  assert.match(ergebnis.ausgabe, /Probe grün/);
  assert.match(ergebnis.ausgabe, new RegExp(`::add-mask::${ZIEL.replace("+", "\\+")}`));
});

test("Zeitplan-Lauf mit fehlendem Probe-Zugang oder Alarmweg ist rot, ohne Anruf", async () => {
  const faelle = [
    { umgebung: { GITHUB_EVENT_NAME: "schedule", STAGING_PROBE_ZIEL: "" }, name: "staging_probe_ziel" },
    { umgebung: { GITHUB_EVENT_NAME: "schedule", SLACK_ALERT_URL: "" }, name: "better_stack_alert_url" },
  ];
  for (const { umgebung, name } of faelle) {
    const ergebnis = await aufrufen({ umgebung });
    assert.equal(ergebnis.code, 1);
    assert.match(ergebnis.ausgabe, new RegExp(`probe_uebersprungen_${name}_fehlt`));
    assert.ok(!ergebnis.ausgabe.includes("ANRUF"));
  }
});

test("Push- und Handstart-Lauf mit fehlendem Probe-Zugang ist rot", async () => {
  for (const ereignis of ["push", "workflow_dispatch"]) {
    const ergebnis = await aufrufen({ umgebung: { GITHUB_EVENT_NAME: ereignis, STAGING_PROBE_ZIEL: "" } });
    assert.equal(ergebnis.code, 1);
    assert.match(ergebnis.ausgabe, /probe_uebersprungen_staging_probe_ziel_fehlt/);
  }
});

test("auflegen ohne Anrufer-Modul: nichts beendet, Lauf rot", async () => {
  const ergebnis = await aufrufen({ argumente: ["auflegen"], umgebung: { PROBE_ANRUFER_MODUL: "" } });
  assert.equal(ergebnis.code, 1);
  assert.match(ergebnis.ausgabe, /probe_anrufer_fehlt/);
});
