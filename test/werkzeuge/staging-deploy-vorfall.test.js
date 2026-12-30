import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { after, test } from "node:test";

import { bashSchritt, EREIGNISSE, GRUEN, laeuft, laufendeSchritte, ROT, runnerUmgebung, umgebungVon, workflow } from "../helpers/workflow-ausdruck.js";

const COMMIT = "e".repeat(40);
const { jobs: JOBS, on: AUSLOESER } = workflow("staging.yml");
const server = [];
const MINUTE = 60 * 1000;

after(() => {
  for (const eintrag of server) eintrag.close();
});

function dienstStarten(behandeln) {
  const dienst = createServer((anfrage, rueckgabe) => {
    const teile = [];
    anfrage.on("data", (stueck) => teile.push(stueck));
    anfrage.on("end", () => behandeln(anfrage, Buffer.concat(teile).toString(), rueckgabe));
  });
  server.push(dienst);
  return new Promise((fertig) => dienst.listen(0, "127.0.0.1", () => fertig(dienst.address().port)));
}

function deployIssue(vorMinuten) {
  return {
    number: 31,
    title: "Staging-Deploy rot",
    user: { login: "github-actions[bot]" },
    updated_at: new Date(Date.now() - vorMinuten * MINUTE).toISOString(),
  };
}

async function aufrufen({ mitAdresse = true, antwort = 200, offene = [] } = {}) {
  const empfangen = [];
  const geschrieben = [];
  const betterStack = await dienstStarten((anfrage, roh, rueckgabe) => {
    empfangen.push({ methode: anfrage.method, pfad: anfrage.url, koerper: JSON.parse(roh) });
    rueckgabe.writeHead(antwort);
    rueckgabe.end();
  });
  const github = await dienstStarten((anfrage, roh, rueckgabe) => {
    if (anfrage.method !== "GET") geschrieben.push({ methode: anfrage.method, koerper: JSON.parse(roh) });
    rueckgabe.writeHead(anfrage.method === "POST" ? 201 : 200, { "content-type": "application/json" });
    rueckgabe.end(JSON.stringify(anfrage.method === "GET" ? offene : { number: 9 }));
  });
  const adresse = `http://127.0.0.1:${betterStack}/geheim-pfad`;
  const env = {
    PATH: process.env.PATH,
    GITHUB_TOKEN: "t",
    GITHUB_REPOSITORY: "sundartha/hermes",
    GITHUB_RUN_ID: "78",
    GITHUB_API_URL: `http://127.0.0.1:${github}`,
    ...(mitAdresse ? { BETTER_STACK_ALERT_URL: adresse } : {}),
  };
  const kind = spawn("node", ["tools/deploy-weg.mjs", "hoertest", "--anlass", "staginglauf", "--commit", COMMIT, "--teile", ""], { env });
  let ausgabe = "";
  kind.stdout.on("data", (stueck) => (ausgabe += stueck));
  kind.stderr.on("data", (stueck) => (ausgabe += stueck));
  const code = await new Promise((fertig) => kind.on("close", fertig));
  return { empfangen, geschrieben, ausgabe, code, adresse };
}

test("Roter Staging-Deploy: genau ein Vorfall mit Titel, Commit, Lauf, Umgebung und erstem Schritt geht an Better Stack", async () => {
  const { empfangen, code } = await aufrufen();
  assert.equal(code, 0);
  assert.equal(empfangen.length, 1);
  assert.equal(empfangen[0].methode, "POST");
  assert.equal(empfangen[0].pfad, "/geheim-pfad");
  const { incident, text } = empfangen[0].koerper;
  assert.deepEqual(incident, { id: "deploy-staging", status: "alert" });
  assert.match(text, /Staging-Deploy rot/);
  assert.match(text, new RegExp(COMMIT));
  assert.match(text, /https:\/\/github\.com\/sundartha\/hermes\/actions\/runs\/78/);
  assert.match(text, /Staging/);
  assert.match(text, /Erster Schritt: Ursache im Lauf lesen/);
});

test("Das Issue „Staging-Deploy rot“ wird angelegt und nennt den Commit", async () => {
  const { geschrieben, ausgabe } = await aufrufen();
  assert.equal(geschrieben.length, 1);
  assert.equal(geschrieben[0].methode, "POST");
  assert.equal(geschrieben[0].koerper.title, "Staging-Deploy rot");
  assert.match(geschrieben[0].koerper.body, new RegExp(COMMIT));
  assert.match(ausgabe, /Staging-Deploy-Issue #9 angelegt/);
});

test("Steht das Issue „Staging-Deploy rot“ schon offen, ersetzt der nächste rote Lauf nur seinen Text und schließt es nicht", async () => {
  const { geschrieben } = await aufrufen({ offene: [deployIssue(59)] });
  assert.deepEqual(geschrieben.map(({ methode, koerper }) => ({ methode, felder: Object.keys(koerper) })), [{ methode: "PATCH", felder: ["body"] }]);
});

test("Entprellen: offenes Issue vor 59 Minuten geändert löst keinen zweiten Vorfall aus", async () => {
  const { empfangen, code, ausgabe } = await aufrufen({ offene: [deployIssue(59)] });
  assert.equal(code, 0);
  assert.equal(empfangen.length, 0);
  assert.match(ausgabe, /Staging-Deploy-Issue #31: Text ersetzt/);
  assert.match(ausgabe, /Better Stack: kein neuer Vorfall/);
});

test("Entprellen: offenes Issue vor 61 Minuten geändert löst einen neuen Vorfall aus", async () => {
  const { empfangen, code } = await aufrufen({ offene: [deployIssue(61)] });
  assert.equal(code, 0);
  assert.equal(empfangen.length, 1);
});

test("Ohne Secret überspringt der Schritt sauber und bleibt grün", async () => {
  const { empfangen, code, ausgabe } = await aufrufen({ mitAdresse: false });
  assert.equal(code, 0);
  assert.equal(empfangen.length, 0);
  assert.match(ausgabe, /Better Stack: übersprungen \(BETTER_STACK_ALERT_URL fehlt\)/);
});

test("Nimmt Better Stack nicht an (HTTP 500), bleibt der Lauf grün und nennt nur den Status", async () => {
  const { code, ausgabe } = await aufrufen({ antwort: 500 });
  assert.equal(code, 0);
  assert.match(ausgabe, /Better Stack: nicht zugestellt \(HTTP 500\)/);
});

test("Die Adresse steht nie im sichtbaren Lauf-Log", async () => {
  const { ausgabe: roh, adresse } = await aufrufen();
  assert.ok(roh.includes("::add-mask::" + adresse));
  const sichtbar = roh.split("\n").filter((zeile) => !zeile.startsWith("::add-mask::")).join("\n");
  assert.ok(!sichtbar.includes(adresse));
  assert.ok(!sichtbar.includes("geheim-pfad"));
  assert.match(sichtbar, /Better Stack: Vorfall gesendet/);
});

async function mitSlack({ slack = true, betterStack = false, slackAntwort = 200, offene = [], anlass = "staginglauf" } = {}) {
  const empfangen = [];
  const dienst = (name, antwort) =>
    dienstStarten((anfrage, roh, rueckgabe) => {
      empfangen.push({ name, methode: anfrage.method, pfad: anfrage.url, koerper: JSON.parse(roh) });
      rueckgabe.writeHead(antwort);
      rueckgabe.end();
    });
  const slackPort = await dienst("slack", slackAntwort);
  const betterPort = await dienst("better", 200);
  const github = await dienstStarten((anfrage, roh, rueckgabe) => {
    rueckgabe.writeHead(anfrage.method === "POST" ? 201 : 200, { "content-type": "application/json" });
    rueckgabe.end(JSON.stringify(anfrage.method === "GET" ? offene : { number: 9 }));
  });
  const slackAdresse = `http://127.0.0.1:${slackPort}/slack-geheim`;
  const env = {
    PATH: process.env.PATH,
    GITHUB_TOKEN: "t",
    GITHUB_REPOSITORY: "sundartha/hermes",
    GITHUB_RUN_ID: "78",
    GITHUB_API_URL: `http://127.0.0.1:${github}`,
    ...(slack ? { SLACK_ALERT_URL: slackAdresse } : {}),
    ...(betterStack ? { BETTER_STACK_ALERT_URL: `http://127.0.0.1:${betterPort}/bs` } : {}),
  };
  const kind = spawn("node", ["tools/deploy-weg.mjs", "hoertest", "--anlass", anlass, "--commit", COMMIT, "--teile", ""], { env });
  let ausgabe = "";
  kind.stdout.on("data", (stueck) => (ausgabe += stueck));
  kind.stderr.on("data", (stueck) => (ausgabe += stueck));
  const code = await new Promise((fertig) => kind.on("close", fertig));
  const sichtbar = ausgabe.split("\n").filter((zeile) => !zeile.startsWith("::add-mask::")).join("\n");
  return { empfangen, ausgabe, sichtbar, code, slackAdresse };
}

for (const anlass of ["nachtlauf", "staginglauf"]) {
  test(`Slack allein (${anlass}): genau ein POST mit Körper {text}, Ausgabe „Slack: Vorfall gesendet“`, async () => {
    const { empfangen, sichtbar, code } = await mitSlack({ anlass });
    assert.equal(code, 0);
    assert.equal(empfangen.length, 1);
    assert.equal(empfangen[0].name, "slack");
    assert.equal(empfangen[0].methode, "POST");
    assert.equal(empfangen[0].pfad, "/slack-geheim");
    assert.deepEqual(Object.keys(empfangen[0].koerper), ["text"]);
    assert.match(empfangen[0].koerper.text, new RegExp(COMMIT));
    assert.match(empfangen[0].koerper.text, /actions\/runs\/78/);
    assert.match(empfangen[0].koerper.text, /Umgebung: Staging/);
    assert.match(sichtbar, /Slack: Vorfall gesendet/);
    assert.doesNotMatch(sichtbar, /Better Stack: Vorfall gesendet/);
  });
}

test("Beide Wege: je ein POST, Slack zuerst, Better Stack bekommt den bisherigen Körper", async () => {
  const { empfangen, code } = await mitSlack({ betterStack: true });
  assert.equal(code, 0);
  assert.deepEqual(empfangen.map((eintrag) => eintrag.name), ["slack", "better"]);
  assert.deepEqual(Object.keys(empfangen[1].koerper), ["incident", "text"]);
  assert.deepEqual(empfangen[1].koerper.incident, { id: "deploy-staging", status: "alert" });
  assert.equal(empfangen[1].koerper.text, empfangen[0].koerper.text);
});

test("Ohne beide Secrets: Slack und Better Stack übersprungen, Exit 0, kein POST", async () => {
  const { empfangen, sichtbar, code } = await mitSlack({ slack: false });
  assert.equal(code, 0);
  assert.equal(empfangen.length, 0);
  assert.match(sichtbar, /Slack: übersprungen \(SLACK_ALERT_URL fehlt\)/);
  assert.match(sichtbar, /Better Stack: übersprungen \(BETTER_STACK_ALERT_URL fehlt\)/);
});

test("Nimmt Slack nicht an (HTTP 300), bleibt Exit 0, nur der Status steht im Log, nie die Adresse", async () => {
  const { empfangen, ausgabe, sichtbar, code, slackAdresse } = await mitSlack({ slackAntwort: 300, betterStack: true });
  assert.equal(code, 0);
  assert.match(sichtbar, /Slack: nicht zugestellt \(HTTP 300\)/);
  assert.equal(empfangen.length, 2);
  assert.ok(ausgabe.includes("::add-mask::" + slackAdresse));
  assert.ok(!sichtbar.includes(slackAdresse));
  assert.ok(!sichtbar.includes("slack-geheim"));
});

test("Slack: HTTP 299 gilt als zugestellt", async () => {
  const { sichtbar } = await mitSlack({ slackAntwort: 299 });
  assert.match(sichtbar, /Slack: Vorfall gesendet/);
});

test("Entprellen gilt für beide Wege: Issue vor 59 Minuten geändert, kein POST, beide melden es", async () => {
  const gesperrt = await mitSlack({ betterStack: true, offene: [deployIssue(59)] });
  assert.equal(gesperrt.empfangen.length, 0);
  assert.match(gesperrt.sichtbar, /Slack: kein neuer Vorfall/);
  assert.match(gesperrt.sichtbar, /Better Stack: kein neuer Vorfall/);
  const frei = await mitSlack({ betterStack: true, offene: [deployIssue(61)] });
  assert.equal(frei.empfangen.length, 2);
});

async function alarmprobeLaufen({ slack = true, slackAntwort = 200 } = {}) {
  const empfangen = [];
  const dienst = (name, antwort) =>
    dienstStarten((anfrage, roh, rueckgabe) => {
      empfangen.push({ name, methode: anfrage.method, pfad: anfrage.url, roh });
      rueckgabe.writeHead(antwort, { "content-type": "application/json" });
      rueckgabe.end(JSON.stringify(deployIssue(1)));
    });
  const slackPort = await dienst("slack", slackAntwort);
  const betterPort = await dienst("better", 200);
  const github = await dienst("github", 200);
  const env = {
    PATH: process.env.PATH,
    GITHUB_TOKEN: "t",
    GITHUB_REPOSITORY: "sundartha/hermes",
    GITHUB_RUN_ID: "78",
    GITHUB_API_URL: `http://127.0.0.1:${github}`,
    BETTER_STACK_ALERT_URL: `http://127.0.0.1:${betterPort}/bs`,
    ...(slack ? { SLACK_ALERT_URL: `http://127.0.0.1:${slackPort}/slack-geheim` } : {}),
  };
  const kind = spawn("node", ["tools/deploy-weg.mjs", "alarmprobe"], { env });
  let ausgabe = "";
  kind.stdout.on("data", (stueck) => (ausgabe += stueck));
  kind.stderr.on("data", (stueck) => (ausgabe += stueck));
  const code = await new Promise((fertig) => kind.on("close", fertig));
  const sichtbar = ausgabe.split("\n").filter((zeile) => !zeile.startsWith("::add-mask::")).join("\n");
  return { empfangen, sichtbar, code };
}

test("Alarmprobe: Slack antwortet 200, genau ein POST mit dem Probetext und Lauf-Adresse, Exit 0", async () => {
  const { empfangen, sichtbar, code } = await alarmprobeLaufen();
  assert.equal(code, 0);
  assert.equal(empfangen.length, 1);
  assert.equal(empfangen[0].name, "slack");
  assert.equal(empfangen[0].methode, "POST");
  assert.equal(empfangen[0].pfad, "/slack-geheim");
  assert.deepEqual(JSON.parse(empfangen[0].roh), {
    text: "Probe, kein echter Fehler (Alarmweg-Probe, Lauf https://github.com/sundartha/hermes/actions/runs/78)",
  });
  assert.match(sichtbar, /Slack: Vorfall gesendet/);
});

test("Alarmprobe: Slack antwortet 500, die Ausgabe nennt den Status", async () => {
  const { empfangen, sichtbar } = await alarmprobeLaufen({ slackAntwort: 500 });
  assert.equal(empfangen.length, 1);
  assert.match(sichtbar, /Slack: nicht zugestellt \(HTTP 500\)/);
  assert.doesNotMatch(sichtbar, /Vorfall gesendet/);
});

test("Alarmprobe: ohne SLACK_ALERT_URL steht übersprungen, nichts wird gesendet, Exit 1", async () => {
  const { empfangen, sichtbar, code } = await alarmprobeLaufen({ slack: false });
  assert.equal(code, 1);
  assert.equal(empfangen.length, 0);
  assert.match(sichtbar, /Slack: übersprungen \(SLACK_ALERT_URL fehlt\)/);
});

test("Alarmprobe: kein Issue, kein Better-Stack-Vorfall, keine Entprellung trotz frisch gemeldetem Vorfall", async () => {
  const { empfangen } = await alarmprobeLaufen();
  assert.deepEqual(empfangen.map((eintrag) => eintrag.name), ["slack"]);
});

const vorgaben = () => Object.fromEntries(Object.entries(AUSLOESER.workflow_dispatch.inputs).map(([name, eingabe]) => [name, eingabe.default]));
const vonHand = (gewaehlt) => ({ github: { event_name: "workflow_dispatch" }, inputs: { ...vorgaben(), ...gewaehlt } });
const PUSH = { github: EREIGNISSE.push };
const NACHTS = { github: EREIGNISSE.schedule };

async function meldungenDesLaufs(start, status) {
  const meldungen = [];
  const empfaenger = async (an, antwort) => {
    const port = await dienstStarten((anfrage, roh, rueckgabe) => {
      if (anfrage.method === "POST") {
        const { title, text } = JSON.parse(roh);
        meldungen.push({ an, meldung: title ?? text.split("\n")[0] });
      }
      rueckgabe.writeHead(anfrage.method === "POST" && an === "GitHub" ? 201 : 200, { "content-type": "application/json" });
      rueckgabe.end(JSON.stringify(anfrage.method === "GET" ? [] : antwort));
    });
    return `http://127.0.0.1:${port}`;
  };
  const github = await empfaenger("GitHub", { number: 9 });
  const anbieterStatus = `${await empfaenger("Anbieter", {})}/status.json`;
  const secrets = { SLACK_ALERT_URL: await empfaenger("Slack", {}), BETTER_STACK_ALERT_URL: await empfaenger("Better Stack", {}) };
  const kontext = { ...start, github: { ...start.github, token: "t" }, secrets };
  const vomRunner = { GITHUB_SHA: COMMIT, GITHUB_REPOSITORY: "sundartha/hermes", GITHUB_RUN_ID: "78", GITHUB_API_URL: github, STATUS_TELNYX_URL: anbieterStatus, STATUS_ELEVENLABS_URL: anbieterStatus };
  for (const schritt of laufendeSchritte(JOBS.staging, kontext, status).filter(({ run }) => run)) {
    const { status: ende, ausgabe } = await bashSchritt(schritt, { umgebung: runnerUmgebung({ ...vomRunner, ...umgebungVon(schritt, kontext) }) });
    assert.equal(ende, 0, `Schritt „${schritt.name}“: ${ausgabe}`);
  }
  return meldungen;
}

const ueberall = (titel) => [
  { an: "GitHub", meldung: titel },
  { an: "Slack", meldung: `${titel} (Commit ${COMMIT}).` },
  { an: "Better Stack", meldung: `${titel} (Commit ${COMMIT}).` },
];

for (const { lauf, start, status, erwartet } of [
  { lauf: "Wird Staging nach einem Merge rot, geht „Staging-Deploy rot“ als Issue, an Slack und an Better Stack", start: PUSH, status: ROT, erwartet: ueberall("Staging-Deploy rot") },
  { lauf: "Wird der Nachtlauf rot, geht „Staging-Nachtlauf rot“ als Issue, an Slack und an Better Stack", start: NACHTS, status: ROT, erwartet: ueberall("Staging-Nachtlauf rot") },
  { lauf: "Wird ein von Hand gestarteter Lauf rot, wird nichts gemeldet", start: vonHand({}), status: ROT, erwartet: [] },
  {
    lauf: "Von Hand mit alarmprobe gestartet, bekommt nur Slack die Probemeldung",
    start: vonHand({ alarmprobe: true }),
    status: GRUEN,
    erwartet: [{ an: "Slack", meldung: "Probe, kein echter Fehler (Alarmweg-Probe, Lauf https://github.com/sundartha/hermes/actions/runs/78)" }],
  },
]) {
  test(`Ablauf staging: ${lauf}`, async () => {
    assert.deepEqual(await meldungenDesLaufs(start, status), erwartet);
  });
}

test("Ablauf staging: der Job darf Issues schreiben, um einen roten Lauf zu melden, und sonst nur den Code lesen", () => {
  assert.deepEqual(JOBS.staging.permissions, { contents: "read", issues: "write" });
});

for (const [lauf, start] of [["nach einem Merge", PUSH], ["in der Nacht", NACHTS]]) {
  test(`Ablauf staging: ein grüner Lauf ${lauf} schließt kein Issue, neben den Hermes-Programmen holt er nur Repo und Pakete`, () => {
    const schritte = laufendeSchritte(JOBS.staging, { ...start, steps: { pruefung: { outcome: "success" }, monatspruefung: { outcome: "success" } } }, GRUEN);
    const gestartet = schritte.map(({ run, uses }) => run ?? uses.split("@")[0]);
    const uebrige = gestartet.filter((was) => !/^node [^\n;&|]+$/.test(was));
    assert.deepEqual(uebrige, ["actions/checkout", "./.github/actions/node-npm-ci"]);
  });
}

for (const [secret, erlaubt] of Object.entries({
  SLACK_ALERT_URL: ["alarmprobe", "hoertest", "hoertest", "pruefung"],
  BETTER_STACK_ALERT_URL: ["hoertest", "hoertest"],
})) {
  test(`Ablauf staging: ${secret} bekommen nur die Schritte, die melden`, () => {
    const { jobs, ...rest } = workflow("staging.yml");
    const stellen = [rest, ...Object.values(jobs).flatMap(({ steps, ...job }) => [job, ...steps])];
    const mitSecret = stellen.filter((stelle) => JSON.stringify(stelle).includes(secret));
    assert.deepEqual(mitSecret.map(({ run, name }) => /^node tools\/deploy-weg\.mjs (\S+)/.exec(run)?.[1] ?? name).sort(), erlaubt);
  });
}

test("Ablauf staging: ein Handstart ohne Auswahl prüft Staging, ohne Alarmprobe und ohne absichtliches Rot", () => {
  assert.deepEqual(vorgaben(), { alarmprobe: false, absichtlich_rot: false });
});

function stagingLaeuft(ereignis, inputs, bauen) {
  const lage = { github: { event_name: ereignis }, inputs };
  if (!laeuft(JOBS.entscheiden.if, lage)) return "nicht einmal die Entscheidung läuft";
  return laeuft(JOBS.staging.if, { ...lage, needs: { entscheiden: { result: "success", outputs: { bauen } } } });
}

function alleHandstarts() {
  return Object.entries(AUSLOESER.workflow_dispatch.inputs).reduce(
    (bisher, [name, { type, options }]) => bisher.flatMap((eingaben) => (type === "boolean" ? [true, false] : options).map((wert) => ({ ...eingaben, [name]: wert }))),
    [{}],
  );
}

test("Workflow: Push, Zeitplan und jeder Handstart, den die Eingaben erlauben, prüfen Staging genau dann, wenn entscheiden bauen=ja sagt", () => {
  const starts = [["push", {}], ["schedule", {}], ...alleHandstarts().map((eingaben) => ["workflow_dispatch", eingaben])];
  for (const [ereignis, eingaben] of starts) {
    const start = `${ereignis} mit ${JSON.stringify(eingaben)}`;
    assert.equal(stagingLaeuft(ereignis, eingaben, "ja"), true, start);
    assert.equal(stagingLaeuft(ereignis, eingaben, "nein"), false, start);
  }
});

test("Workflow: von Hand lassen sich nur die Alarmprobe und der absichtlich rote Lauf wählen, ein Lastlauf nicht", () => {
  assert.deepEqual(Object.keys(AUSLOESER.workflow_dispatch.inputs).sort(), ["absichtlich_rot", "alarmprobe"]);
});
