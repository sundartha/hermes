import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { after, test } from "node:test";

const COMMIT = "d".repeat(40);
const server = [];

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

async function aufrufen() {
  const empfangen = [];
  const betterStack = await dienstStarten((anfrage, roh, rueckgabe) => {
    empfangen.push({ methode: anfrage.method, pfad: anfrage.url, koerper: JSON.parse(roh) });
    rueckgabe.writeHead(200);
    rueckgabe.end();
  });
  const github = await dienstStarten((anfrage, _roh, rueckgabe) => {
    rueckgabe.writeHead(anfrage.method === "POST" ? 201 : 200, { "content-type": "application/json" });
    rueckgabe.end(JSON.stringify(anfrage.method === "GET" ? [] : { number: 9 }));
  });
  const env = {
    PATH: process.env.PATH,
    GITHUB_TOKEN: "t",
    GITHUB_REPOSITORY: "sundartha/hermes",
    GITHUB_RUN_ID: "77",
    GITHUB_API_URL: `http://127.0.0.1:${github}`,
    BETTER_STACK_ALERT_URL: `http://127.0.0.1:${betterStack}/geheim-pfad`,
  };
  const kind = spawn("node", ["tools/deploy-weg.mjs", "hoertest", "--anlass", "nachtlauf", "--commit", COMMIT, "--teile", ""], { env, stdio: "ignore" });
  const code = await new Promise((fertig) => kind.on("close", fertig));
  return { empfangen, code };
}

test("Roter Nachtlauf: genau ein Vorfall mit Titel, Commit, Lauf, Umgebung und erstem Schritt geht an die Better-Stack-Adresse", async () => {
  const { empfangen, code } = await aufrufen();
  assert.equal(code, 0);
  assert.equal(empfangen.length, 1);
  assert.equal(empfangen[0].methode, "POST");
  assert.equal(empfangen[0].pfad, "/geheim-pfad");
  const { incident, text } = empfangen[0].koerper;
  assert.deepEqual(incident, { id: "nachtlauf-staging", status: "alert" });
  assert.match(text, /Staging-Nachtlauf rot/);
  assert.match(text, new RegExp(COMMIT));
  assert.match(text, /https:\/\/github\.com\/sundartha\/hermes\/actions\/runs\/77/);
  assert.match(text, /Staging/);
  assert.match(text, /Erster Schritt: Ursache im Lauf lesen/);
});
