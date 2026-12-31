import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, test } from "node:test";

import { anbieterStoerungen } from "../../tools/deploy-weg/netz.mjs";
import { antwortetNie, mitKurzerFrist } from "../gemeinsam/kurze-antwortfrist.mjs";
import { skriptLauf } from "../gemeinsam/skript-lauf.js";

const COMMIT = "e".repeat(40);
const MINUTE = 60 * 1000;
const server = [];

after(() => {
  for (const eintrag of server) {
    eintrag.closeAllConnections();
    eintrag.close();
  }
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

function statusDienst(verhalten) {
  return dienstStarten((_anfrage, _roh, rueckgabe) => {
    if (verhalten === "503") {
      rueckgabe.writeHead(503, { "content-type": "application/json" });
      return rueckgabe.end(JSON.stringify({ status: { indicator: "major" } }));
    }
    rueckgabe.writeHead(200, { "content-type": "application/json" });
    rueckgabe.end(verhalten === "kaputt" ? "<html>" : JSON.stringify({ status: { indicator: verhalten } }));
  });
}

async function aufrufen({ telnyx = "none", elevenlabs = "none", anlass = "nachtlauf", offene = [] } = {}) {
  const empfangen = [];
  const schreibend = [];
  const slack = await dienstStarten((_anfrage, roh, rueckgabe) => {
    empfangen.push(JSON.parse(roh));
    rueckgabe.writeHead(200);
    rueckgabe.end();
  });
  const github = await dienstStarten((anfrage, roh, rueckgabe) => {
    rueckgabe.writeHead(anfrage.method === "POST" ? 201 : 200, { "content-type": "application/json" });
    if (anfrage.method !== "GET") schreibend.push({ methode: anfrage.method, pfad: anfrage.url, roh });
    rueckgabe.end(JSON.stringify(anfrage.method === "GET" ? offene : { number: 9 }));
  });
  const telnyxPort = await statusDienst(telnyx);
  const elevenPort = await statusDienst(elevenlabs);
  const env = {
    PATH: process.env.PATH,
    GITHUB_TOKEN: "t",
    GITHUB_REPOSITORY: "sundartha/hermes",
    GITHUB_RUN_ID: "77",
    GITHUB_API_URL: `http://127.0.0.1:${github}`,
    SLACK_ALERT_URL: `http://127.0.0.1:${slack}/s`,
    STATUS_TELNYX_URL: `http://127.0.0.1:${telnyxPort}/api/v2/status.json`,
    STATUS_ELEVENLABS_URL: `http://127.0.0.1:${elevenPort}/api/v2/status.json`,
  };
  const argumente = ["tools/deploy-weg.mjs", "hoertest", "--anlass", anlass, "--commit", COMMIT, "--teile", ""];
  const { status: code } = await skriptLauf("deploy-weg hoertest", ["node", ...argumente], { env });
  return { empfangen, schreibend, code };
}

const STOERUNG = "Anbieter meldet gerade Störung";

const STATUSSEITEN = [
  { fall: "Telnyx meldet minor", telnyx: "minor", elevenlabs: "none", gestoert: ["Telnyx"] },
  { fall: "Telnyx meldet major", telnyx: "major", elevenlabs: "none", gestoert: ["Telnyx"] },
  { fall: "Telnyx meldet critical", telnyx: "critical", elevenlabs: "none", gestoert: ["Telnyx"] },
  { fall: "nur ElevenLabs meldet major", telnyx: "none", elevenlabs: "major", gestoert: ["ElevenLabs"] },
  { fall: "beide melden none", telnyx: "none", elevenlabs: "none", gestoert: [] },
  { fall: "beide melden Wartung", telnyx: "maintenance", elevenlabs: "maintenance", gestoert: [] },
  { fall: "beide antworten kaputt", telnyx: "kaputt", elevenlabs: "kaputt", gestoert: [] },
  { fall: "beide antworten mit 503", telnyx: "503", elevenlabs: "503", gestoert: [] },
];

for (const { fall, telnyx, elevenlabs, gestoert } of STATUSSEITEN) {
  test(`Statusseiten der Anbieter: ${fall}, als gestört gilt ${gestoert[0] ?? "keiner"}`, async () => {
    const anbieter = [
      { name: "Telnyx", url: `http://127.0.0.1:${await statusDienst(telnyx)}` },
      { name: "ElevenLabs", url: `http://127.0.0.1:${await statusDienst(elevenlabs)}` },
    ];
    assert.deepEqual(await anbieterStoerungen(anbieter), gestoert);
  });
}

for (const anlass of ["nachtlauf", "staginglauf"]) {
  test(`Anlass ${anlass}: Meldet Telnyx eine Störung, trägt der Slack-Text die Telnyx-Zeile und keine andere`, async () => {
    const { empfangen, code } = await aufrufen({ anlass, telnyx: "major" });
    assert.equal(code, 0);
    assert.equal(empfangen.length, 1);
    const zeilen = empfangen[0].text.split("\n");
    assert.deepEqual(zeilen.filter((zeile) => zeile.startsWith(STOERUNG)), [`${STOERUNG}: Telnyx`]);
  });
}

test("Beide Anbieter melden eine Störung: beide Zeilen stehen im Text", async () => {
  const { empfangen } = await aufrufen({ telnyx: "major", elevenlabs: "minor" });
  assert.ok(empfangen[0].text.includes(`${STOERUNG}: Telnyx`));
  assert.ok(empfangen[0].text.includes(`${STOERUNG}: ElevenLabs`));
});

test("Meldet kein Anbieter eine Störung, nennt der Slack-Text keinen Anbieter, nur den Anlass und den ersten Schritt", async () => {
  const { empfangen } = await aufrufen();
  assert.equal(empfangen.length, 1);
  assert.ok(!empfangen[0].text.includes("Anbieter"));
  assert.match(empfangen[0].text, /Staging-Nachtlauf rot/);
  assert.match(empfangen[0].text, /Erster Schritt: Ursache im Lauf lesen/);
});

test("Antwortet eine Statusseite 5 Sekunden lang nicht, gilt ihr Anbieter nicht als gestört, und die Störung des anderen wird trotzdem genannt", async (t) => {
  t.mock.method(globalThis, "fetch", async (adresse, init) =>
    adresse === "https://status.telnyx.example" ? antwortetNie(adresse, init) : Response.json({ status: { indicator: "major" } }),
  );
  let gestoert;
  const fristen = await mitKurzerFrist(async () => {
    gestoert = await anbieterStoerungen([
      { name: "Telnyx", url: "https://status.telnyx.example" },
      { name: "ElevenLabs", url: "https://status.elevenlabs.example" },
    ]);
  });
  assert.deepEqual(gestoert, ["ElevenLabs"]);
  assert.deepEqual(fristen, [5000, 5000], "jede Statusseite hat 5 Sekunden Zeit");
});

test("Entprellt: auch bei Störung geht keine Meldung raus, das Issue bleibt ein Ersetzen", async () => {
  const offene = [
    {
      number: 12,
      title: "Staging-Nachtlauf rot",
      user: { login: "github-actions[bot]" },
      updated_at: new Date(Date.now() - 59 * MINUTE).toISOString(),
    },
  ];
  const { empfangen, schreibend } = await aufrufen({ telnyx: "major", offene });
  assert.equal(empfangen.length, 0);
  assert.equal(schreibend.length, 1);
  assert.equal(schreibend[0].methode, "PATCH");
  assert.ok(!schreibend[0].roh.includes("Anbieter"));
});

test("Der Hinweis steht nicht im GitHub-Issue", async () => {
  const { schreibend } = await aufrufen({ telnyx: "major" });
  assert.equal(schreibend.length, 1);
  assert.ok(!schreibend[0].roh.includes("Anbieter"));
});
