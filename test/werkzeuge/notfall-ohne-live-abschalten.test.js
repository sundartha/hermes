import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { after, test } from "node:test";

import { parse } from "yaml";

const NOTFALL = parse(readFileSync(new URL("../../.github/workflows/notfall.yml", import.meta.url), "utf8"));
const SCHLUESSEL = "rnd_" + "k".repeat(30);
const DIENST = "srv-notfall1";
const PERSONEN = "contains(fromJSON('[\"Antonio20045\",\"jonas986\"]'), github.";
const server = [];

after(() => {
  for (const eintrag of server) eintrag.close();
});

function bedingung(job) {
  return job.if.replace(/\s+/g, " ").trim();
}

test("notfall hat keinen Job, der einen Workflow abschaltet", () => {
  const abschalten = Object.entries(NOTFALL.jobs)
    .filter(([, job]) => (job.steps ?? []).some((schritt) => /gh workflow disable/.test(schritt.run ?? "")))
    .map(([name]) => name);
  assert.deepEqual(abschalten, [], "kein Job von notfall darf einen Workflow abschalten");
});

test("zurueckrollen startet ohne Vorgänger-Job mit unveränderten Bedingungen und Schutz", () => {
  const job = NOTFALL.jobs.zurueckrollen;
  assert.equal(job.needs, undefined, "zurueckrollen darf auf keinen anderen Job warten");
  assert.equal(
    bedingung(job),
    "inputs.aktion == 'zurueckrollen' && github.ref == 'refs/heads/master' && " +
      `${PERSONEN}triggering_actor) && ${PERSONEN}actor)`,
  );
  assert.equal(job.environment, "produktion");
  assert.deepEqual(job.permissions, { contents: "read" });
  assert.deepEqual(job.concurrency, { group: "notfall-rollback", "cancel-in-progress": false });
});

async function renderOhneDienst() {
  const aufrufe = [];
  const antwort = createServer((anfrage, rueckgabe) => {
    aufrufe.push(`${anfrage.method} ${new URL(anfrage.url, "http://x").pathname}`);
    rueckgabe.writeHead(500, { "content-type": "application/json" });
    rueckgabe.end("{}");
  });
  await new Promise((fertig) => antwort.listen(0, "127.0.0.1", fertig));
  server.push(antwort);
  return { adresse: `http://127.0.0.1:${antwort.address().port}`, aufrufe };
}

async function zurueckrollen(adresse) {
  const lauf = spawn(process.execPath, ["tools/deploy-weg.mjs", "zurueckrollen", "--ziel", "vorher"], {
    env: {
      PATH: process.env.PATH,
      RENDER_API_KEY: SCHLUESSEL,
      RENDER_API_URL: adresse,
      RENDER_SERVICE_ID: DIENST,
      PRODUKTION_URL: adresse,
    },
  });
  const zeilen = [];
  lauf.stdout.on("data", (stueck) => zeilen.push(...stueck.toString().split("\n")));
  lauf.stderr.on("data", (stueck) => zeilen.push(...stueck.toString().split("\n")));
  const exit = await new Promise((fertig) => lauf.on("close", fertig));
  return { exit, zeilen: zeilen.filter((zeile) => zeile !== "") };
}

test("Rollback außerhalb von Actions nennt keinen Workflow live", async () => {
  const { adresse, aufrufe } = await renderOhneDienst();
  const { zeilen } = await zurueckrollen(adresse);
  assert.ok(aufrufe.length > 0, "der Rollback fragt die Render-Attrappe ab");
  const live = zeilen.filter((zeile) => /gh workflow|Workflow live|live\.yml/.test(zeile));
  assert.deepEqual(live, [], "der Rollback darf keinen Hinweis auf einen Workflow live ausgeben");
});
