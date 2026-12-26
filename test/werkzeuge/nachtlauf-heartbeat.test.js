import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { after, test } from "node:test";

import { GRUEN, ROT, bashSchritt, laeuft, runnerUmgebung, umgebungVon, workflow } from "../helpers/workflow-ausdruck.js";

const { jobs: JOBS } = workflow("staging.yml");
const NAME = "BETTER_STACK_HEARTBEAT_NACHTLAUF";
const PRIVILEGIERTER_PORT_OHNE_LAUSCHER = "http://127.0.0.1:2/geheim-pfad";
const server = [];

after(() => {
  for (const eintrag of server) eintrag.close();
});

function dienstStarten(antwort) {
  const empfangen = [];
  const dienst = createServer((anfrage, rueckgabe) => {
    empfangen.push({ methode: anfrage.method, pfad: anfrage.url });
    rueckgabe.writeHead(antwort);
    rueckgabe.end();
  });
  server.push(dienst);
  return new Promise((fertig) =>
    dienst.listen(0, "127.0.0.1", () => fertig({ port: dienst.address().port, empfangen })),
  );
}

async function aufrufen({ wert = "adresse", antwort = 200, argumente = ["heartbeat", "--name", "nachtlauf"] } = {}) {
  const { port, empfangen } = await dienstStarten(antwort);
  const adresse = `http://127.0.0.1:${port}/geheim-pfad`;
  const env = { PATH: process.env.PATH };
  if (wert === "adresse") env[NAME] = adresse;
  else if (wert !== null) env[NAME] = wert;
  const kind = spawn("node", ["tools/deploy-weg.mjs", ...argumente], { env });
  let ausgabe = "";
  kind.stdout.on("data", (stueck) => (ausgabe += stueck));
  kind.stderr.on("data", (stueck) => (ausgabe += stueck));
  const code = await new Promise((fertig) => kind.on("close", fertig));
  const sichtbar = ausgabe
    .split("\n")
    .filter((zeile) => !zeile.startsWith("::add-mask::"))
    .join("\n");
  return { empfangen, ausgabe, sichtbar, code, adresse };
}

test("Heartbeat mit Adresse: genau ein GET an die Adresse, Exit 0, Meldung gemeldet, Adresse unsichtbar", async () => {
  const { empfangen, code, ausgabe, sichtbar, adresse } = await aufrufen();
  assert.equal(code, 0);
  assert.deepEqual(empfangen, [{ methode: "GET", pfad: "/geheim-pfad" }]);
  assert.match(sichtbar, /^Heartbeat nachtlauf: gemeldet$/m);
  assert.ok(ausgabe.includes("::add-mask::" + adresse));
  assert.ok(!sichtbar.includes("geheim-pfad"));
});

test("Heartbeat ohne Adresse oder mit leerer Adresse: kein Aufruf, übersprungen, Exit 0", async () => {
  for (const wert of [null, ""]) {
    const { empfangen, code, sichtbar } = await aufrufen({ wert });
    assert.equal(code, 0);
    assert.equal(empfangen.length, 0);
    assert.match(sichtbar, /^Heartbeat nachtlauf: übersprungen \(BETTER_STACK_HEARTBEAT_NACHTLAUF fehlt\)$/m);
  }
});

test("Heartbeat mit ungültiger Adresse: übersprungen, Exit 0, der Wert erscheint nirgends", async () => {
  const { empfangen, code, ausgabe } = await aufrufen({ wert: "http://boese.example/geheim-pfad" });
  assert.equal(code, 0);
  assert.equal(empfangen.length, 0);
  assert.match(ausgabe, /Heartbeat nachtlauf: übersprungen/);
  assert.ok(!ausgabe.includes("geheim-pfad"));
});

test("Heartbeat: Grenze der 2xx, Exit bleibt immer 0, bei Fehlern nur der Status", async () => {
  const tabelle = [
    [200, "gemeldet"],
    [299, "gemeldet"],
    [300, "nicht zugestellt (HTTP 300)"],
    [404, "nicht zugestellt (HTTP 404)"],
    [500, "nicht zugestellt (HTTP 500)"],
  ];
  for (const [antwort, erwartet] of tabelle) {
    const { code, sichtbar, empfangen } = await aufrufen({ antwort });
    assert.equal(code, 0);
    assert.equal(empfangen.length, 1);
    assert.ok(sichtbar.split("\n").includes("Heartbeat nachtlauf: " + erwartet), antwort + ": " + sichtbar);
    assert.ok(!sichtbar.includes("geheim-pfad"));
  }
});

test("Heartbeat: Better Stack nicht erreichbar, Exit 0 und nicht zugestellt (HTTP 0)", async () => {
  const { code, sichtbar } = await aufrufen({ wert: PRIVILEGIERTER_PORT_OHNE_LAUSCHER });
  assert.equal(code, 0);
  assert.match(sichtbar, /^Heartbeat nachtlauf: nicht zugestellt \(HTTP 0\)$/m);
});

test("Heartbeat: unbekannter oder fehlender oder doppelter Name bricht mit Exit 1 ab und sendet nichts", async () => {
  const faelle = [
    ["heartbeat", "--name", "testanruf"],
    ["heartbeat"],
    ["heartbeat", "--name", "nachtlauf", "--name", "nachtlauf"],
  ];
  for (const argumente of faelle) {
    const { empfangen, code, ausgabe } = await aufrufen({ argumente });
    assert.equal(code, 1);
    assert.equal(empfangen.length, 0);
    assert.match(ausgabe, /Aufruf: node tools\/deploy-weg\.mjs/);
  }
});

const SCHRITTE = JOBS.staging.steps;
const schrittMit = (befehl) => {
  const treffer = SCHRITTE.filter(({ run }) => befehl.test(run ?? ""));
  assert.equal(treffer.length, 1, `genau ein Schritt im Job staging führt ${befehl} aus`);
  return treffer[0];
};
const PRUEFUNG = schrittMit(/deploy-weg\.mjs staging /);
const PROBE = schrittMit(/probe\.mjs$/);
const MONATSPRUEFUNG = schrittMit(/deploy-weg\.mjs pruefung$/);
const HEARTBEAT = schrittMit(/heartbeat --name nachtlauf/);

const LAGEN = [
  { lage: "alles grün", ereignis: "schedule", pruefung: "success", probe: "success", monat: "success", sendet: true },
  { lage: "nur die Anrufprobe rot", ereignis: "schedule", pruefung: "success", probe: "failure", monat: "skipped", sendet: true },
  { lage: "Staging-Prüfung rot", ereignis: "schedule", pruefung: "failure", probe: "skipped", monat: "skipped", sendet: false },
  { lage: "Staging-Prüfung nicht gelaufen, weil schon der Bau rot war", ereignis: "schedule", pruefung: "skipped", probe: "skipped", monat: "skipped", sendet: false },
  { lage: "monatliche Prüfung der Prüfung rot", ereignis: "schedule", pruefung: "success", probe: "success", monat: "failure", sendet: false },
  { lage: "alles grün", ereignis: "push", pruefung: "success", probe: "skipped", monat: "skipped", sendet: false },
  { lage: "alles grün", ereignis: "workflow_dispatch", pruefung: "success", probe: "success", monat: "skipped", sendet: false },
];

for (const { lage, ereignis, pruefung, probe, monat, sendet } of LAGEN) {
  test(`Nachtlauf-Heartbeat bei ${ereignis}, ${lage}: ${sendet ? "geht raus" : "bleibt aus"}`, () => {
    const steps = { [PRUEFUNG.id]: { outcome: pruefung }, [PROBE.id]: { outcome: probe }, [MONATSPRUEFUNG.id]: { outcome: monat } };
    const status = pruefung === "success" && probe !== "failure" && monat !== "failure" ? GRUEN : ROT;
    assert.equal(laeuft(HEARTBEAT.if, { github: { event_name: ereignis }, inputs: {}, steps }, status), sendet);
  });
}

test("Nachtlauf-Heartbeat: der Schritt kommt nach beiden Prüfungen, deren Ergebnis er braucht", () => {
  for (const vorher of [PRUEFUNG, MONATSPRUEFUNG]) assert.ok(SCHRITTE.indexOf(HEARTBEAT) > SCHRITTE.indexOf(vorher), vorher.name);
});

test("Nachtlauf-Heartbeat: der Schritt meldet mit den Werten aus dem Workflow genau einmal an die Adresse aus dem Secret", async () => {
  const { port, empfangen } = await dienstStarten(200);
  const secrets = { [NAME]: `http://127.0.0.1:${port}/geheim-pfad` };
  const { status, ausgabe } = await bashSchritt(HEARTBEAT, { umgebung: runnerUmgebung(umgebungVon(HEARTBEAT, { secrets })) });
  assert.equal(status, 0, ausgabe);
  assert.deepEqual(empfangen, [{ methode: "GET", pfad: "/geheim-pfad" }]);
});

test("Nachtlauf-Heartbeat: das Secret bekommt nur dieser Schritt", () => {
  const { jobs, ...rest } = workflow("staging.yml");
  const stellen = Object.values(jobs).flatMap(({ steps, ...job }) => [job, ...steps]);
  const mitSecret = [rest, ...stellen].filter((stelle) => JSON.stringify(stelle).includes(`secrets.${NAME}`));
  assert.deepEqual(mitSecret.map(({ name }) => name), [HEARTBEAT.name]);
});
