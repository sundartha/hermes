import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { PROBE_STAGING_TEST_TOKEN } from "../gemeinsam/erfundene-geheimnisse.js";

const ZIEL = "+12722205602";
const GUT = {
  annahmeSekunden: 4,
  begruessung:
    "Guten Tag, hier spricht ein KI-Assistent im Auftrag von Probe GmbH. Das Gespräch wird für meinen Auftraggeber zusammengefasst.",
  sprache: "de",
  auftraggeber: "Probe GmbH",
  dauerSekunden: 30,
  status: "completed",
};

function modulText(mitVorab) {
  return `
export const anrufer = {
  eigeneNummer: async () => ${JSON.stringify(ZIEL)},
  tagesstand: async () => ({ erstversuche: 0, anrufe: 0 }),
  anrufen: async () => {
    process.stdout.write("ANRUF\\n");
    return ${JSON.stringify(GUT)};
  },
  offeneBeenden: async () => 0,${mitVorab ? "\n  vorab: async () => []," : ""}
};
export const uhr = { jetzt: () => 0, warte: async () => {} };
`;
}

function alarmStarten(empfangen) {
  const dienst = createServer((anfrage, rueckgabe) => {
    const teile = [];
    anfrage.on("data", (stueck) => teile.push(stueck));
    anfrage.on("end", () => {
      if (anfrage.method === "GET") {
        rueckgabe.writeHead(200, { "content-type": "application/json" });
        return rueckgabe.end("[]");
      }
      empfangen.push(JSON.parse(Buffer.concat(teile).toString()));
      rueckgabe.writeHead(201, { "content-type": "application/json" });
      return rueckgabe.end(JSON.stringify({ number: 7 }));
    });
  });
  return new Promise((fertig) => dienst.listen(0, "127.0.0.1", () => fertig(dienst)));
}

function aufrufen(env) {
  const kind = spawn("node", ["scripts/anruf-probe/probe.mjs"], { env });
  let ausgabe = "";
  kind.stdout.on("data", (stueck) => (ausgabe += stueck));
  kind.stderr.on("data", (stueck) => (ausgabe += stueck));
  return new Promise((fertig) => kind.on("close", (code) => fertig({ code, ausgabe })));
}

async function probe(mitVorab) {
  const verzeichnis = await mkdtemp(join(tmpdir(), "probe-vorab-fehlt-"));
  const modul = join(verzeichnis, "anrufer.mjs");
  await writeFile(modul, modulText(mitVorab));
  const slack = [];
  const github = [];
  const slackDienst = await alarmStarten(slack);
  const githubDienst = await alarmStarten(github);
  try {
    const ergebnis = await aufrufen({
      PATH: process.env.PATH,
      GITHUB_SHA: "d".repeat(40),
      GITHUB_EVENT_NAME: "schedule",
      STAGING_URL: "https://hermes-staging-erpv.onrender.com",
      STAGING_PROBE_ZIEL: ZIEL,
      STAGING_PROBE_TOKEN: PROBE_STAGING_TEST_TOKEN,
      STAGING_PROBE_AUFTRAGGEBER: "Probe GmbH",
      STAGING_PROBE_VORNAME: "Anna",
      SLACK_ALERT_URL: `http://127.0.0.1:${slackDienst.address().port}/s`,
      GITHUB_TOKEN: "t",
      GITHUB_REPOSITORY: "sundartha/hermes",
      GITHUB_RUN_ID: "88",
      GITHUB_API_URL: `http://127.0.0.1:${githubDienst.address().port}`,
      PROBE_ANRUFER_MODUL: modul,
    });
    return { ...ergebnis, slack, github };
  } finally {
    slackDienst.close();
    githubDienst.close();
    await rm(verzeichnis, { recursive: true, force: true });
  }
}

test("Ohne vorab im Anrufer-Modul ist die Probe rot mit vorab_nicht_lesbar und ruft nicht an", async () => {
  const ergebnis = await probe(false);
  assert.equal(ergebnis.code, 1);
  assert.match(ergebnis.ausgabe, /^Probe rot: vorab_nicht_lesbar$/m);
  assert.equal(ergebnis.ausgabe.includes("ANRUF"), false);
  assert.equal(ergebnis.ausgabe.includes("Probe grün"), false);
});

test("Ohne vorab im Anrufer-Modul geht genau eine Meldung an den Alarmweg und sagt, dass kein Anruf stattfand", async () => {
  const { slack, github } = await probe(false);
  assert.equal(slack.length, 1);
  assert.ok(slack[0].text.includes("Grund: vorab_nicht_lesbar\nEs fand kein Anruf statt."), slack[0].text);
  assert.equal(github.length, 1);
});

test("Mit vorab ohne Mängel im Anrufer-Modul ruft die Probe an und ist grün", async () => {
  const ergebnis = await probe(true);
  assert.equal(ergebnis.code, 0);
  assert.match(ergebnis.ausgabe, /^ANRUF$/m);
  assert.match(ergebnis.ausgabe, /^Probe grün$/m);
});
