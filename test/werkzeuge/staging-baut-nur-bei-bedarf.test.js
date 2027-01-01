import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

import { stagingBauen } from "../../tools/deploy-weg/staging.mjs";

const BASIS = "a".repeat(40);
const UEBERSPRUNGEN = "b".repeat(40);
const KOPF = "c".repeat(40);
const TOKEN = "t".repeat(40);
const server = [];

after(() => {
  for (const eintrag of server) eintrag.close();
});

function sha(nummer) {
  return String(nummer).padStart(40, "1");
}

function merges(anzahl, pfade = ["src/utils/x.js"]) {
  return Array.from({ length: anzahl }, (_leer, nummer) => ({ sha: sha(nummer), pfade }));
}

function lauf(id, headSha, jobs) {
  return { id, head_sha: headSha, jobs };
}

const GEBAUT = lauf(1, BASIS, [{ name: "Staging abwarten und prüfen", conclusion: "success" }]);

async function gegenstelle({ laeufe = [GEBAUT], commits = [], laufStatus = 200 }) {
  const dateien = new Map(commits.filter((eintrag) => eintrag.pfade !== null).map((eintrag) => [eintrag.sha, eintrag.pfade]));
  const antwort = createServer((anfrage, rueckgabe) => {
    const ohneRepo = anfrage.url.replace("/repos/o/r", "");
    const [pfad, abfrage] = ohneRepo.split("?");
    const parameter = new URLSearchParams(abfrage);
    const seite = Number(parameter.get("page") ?? "1");
    const je = Number(parameter.get("per_page") ?? "30");
    let code = 200;
    let koerper = {};
    if (pfad === "/actions/workflows/staging.yml/runs") {
      [code, koerper] = [laufStatus, { workflow_runs: laeufe.slice((seite - 1) * je, seite * je).map(({ id, head_sha }) => ({ id, head_sha })) }];
    } else if (pfad.startsWith("/actions/runs/")) {
      const treffer = laeufe.find((eintrag) => pfad === `/actions/runs/${eintrag.id}/jobs`);
      koerper = { jobs: treffer?.jobs ?? [] };
    } else if (pfad === `/compare/${BASIS}...${KOPF}`) {
      koerper = { total_commits: commits.length, commits: commits.map(({ sha: kennung }) => ({ sha: kennung })) };
    } else if (dateien.has(pfad.replace("/commits/", ""))) {
      koerper = { files: dateien.get(pfad.replace("/commits/", "")).map((filename) => ({ filename })) };
    } else code = 404;
    rueckgabe.writeHead(code, { "content-type": "application/json" });
    rueckgabe.end(JSON.stringify(koerper));
  });
  await new Promise((fertig) => antwort.listen(0, "127.0.0.1", fertig));
  server.push(antwort);
  return `http://127.0.0.1:${antwort.address().port}`;
}

async function entscheiden({ ereignis = "push", ...stand }) {
  const adresse = await gegenstelle(stand);
  const ausgabeDatei = join(mkdtempSync(join(tmpdir(), "staging-bauen-")), "ausgabe");
  const lauf = spawn(process.execPath, ["tools/deploy-weg.mjs", "staging-entscheiden", "--commit", KOPF], {
    env: {
      PATH: process.env.PATH,
      GITHUB_TOKEN: TOKEN,
      GITHUB_REPOSITORY: "o/r",
      GITHUB_API_URL: adresse,
      GITHUB_EVENT_NAME: ereignis,
      GITHUB_OUTPUT: ausgabeDatei,
    },
  });
  const zeilen = [];
  lauf.stdout.on("data", (stueck) => zeilen.push(...stueck.toString().split("\n")));
  const exit = await new Promise((fertig) => lauf.on("close", fertig));
  return { exit, zeilen, ausgabe: readFileSync(ausgabeDatei, "utf8").trim() };
}

test("Handstart baut immer, auch ohne Merge seit dem letzten Stand", async () => {
  const { ausgabe, zeilen } = await entscheiden({ ereignis: "workflow_dispatch", commits: [] });
  assert.equal(ausgabe, "bauen=ja");
  assert.ok(zeilen.includes("Staging wird gebaut: anlass"));
});

test("Ein Merge an README.md und src/anrufe/routen/voice.ts baut sofort, auch bei 1 von 30", async () => {
  const { ausgabe, zeilen } = await entscheiden({ commits: merges(1, ["README.md", "src/anrufe/routen/voice.ts"]) });
  assert.equal(ausgabe, "bauen=ja");
  assert.ok(zeilen.includes("Staging wird gebaut: pfade"));
});

for (const pfad of [
  "src/telephony/adapters/telnyx/voice.ts",
  "src/billing/routen/stripe-webhook.ts",
  "src/mcp/routen/mcp.ts",
  "src/betrieb/routen/intern-status.ts",
  "src/posteingang/routen/api-inbox.ts",
  "src/kundenkonto/routen/api-onboard.ts",
  "src/kundenkonto/request-tenant.ts",
  "src/elevenlabs/convai.ts",
  "src/consult/consult-raised.ts",
  "src/anrufe/routen/voice.ts",
  "src/begriffe/sip-call-id.ts",
  "src/utils/ergebnis-oder-null.ts",
  "src/nummern/inbound-trunk-beleg.ts",
  "src/nummern/nummern-port.ts",
  "src/nummern/nummern-registrierung.ts",
]) {
  test(`Sofortbau: ein einzelner Merge nur an ${pfad} baut Staging sofort`, () => {
    assert.deepEqual(stagingBauen({ ereignis: "push", merges: [[pfad]] }), { bauen: true, bauart: "pfade" });
  });
}

test("Sofortbau: ein einzelner Merge nur an einem anderen Kleinhelfer unter src/utils/ baut nicht sofort", () => {
  assert.deepEqual(stagingBauen({ ereignis: "push", merges: [["src/utils/zeitquelle.ts"]] }), { bauen: false, anzahl: 1 });
});

const mal = (anzahl, pfade) => Array.from({ length: anzahl }, () => pfade);
const CODE = ["src/utils/x.js"];
const LANGER_PFAD = `${"a/".repeat(2000)}${"a".repeat(5000)}.md.js`;

for (const [fall, ereignis, merges, erwartet] of [
  ["29 Merges mit Code bauen noch nicht", "push", mal(29, CODE), { bauen: false, anzahl: 29 }],
  ["der 30. Merge mit Code baut", "push", mal(30, CODE), { bauen: true, bauart: "schwelle" }],
  ["der Nachtlauf baut immer, auch ohne Merge", "schedule", [], { bauen: true, bauart: "anlass" }],
  ["Merges nur an Doku, Tests und Workflows zählen nicht zu den 29", "push", [...mal(29, CODE), ["docs/x.md"], ["test/a.test.js", "apps/web/test/b.test.js"], [".github/workflows/ci.yml", "notiz.md"]], { bauen: false, anzahl: 29 }],
  ["30 Merges nur an der Doku bauen nicht", "push", mal(30, ["docs/x.md"]), { bauen: false, anzahl: 0 }],
  ["Markdown auf oberster Ebene und tief darunter zählt nicht", "push", [CODE, ["a.md"], ["docs/a/b.md", "x/y/z.md"]], { bauen: false, anzahl: 1 }],
  ["eine .mdx-Datei zählt", "push", [["a.mdx"]], { bauen: false, anzahl: 1 }],
  ["ein sehr langer Pfad auf .md.js zählt", "push", [[LANGER_PFAD]], { bauen: false, anzahl: 1 }],
]) {
  test(`Staging bauen: ${fall}`, () => {
    assert.deepEqual(stagingBauen({ ereignis, merges }), erwartet);
  });
}

test("Ein uebersprungener Lauf ist kein gebauter Stand: gezaehlt wird ab dem letzten echten Bau", async () => {
  const laeufe = [lauf(2, UEBERSPRUNGEN, [{ name: "Staging abwarten und prüfen", conclusion: "skipped" }]), GEBAUT];
  const { ausgabe, zeilen } = await entscheiden({ laeufe, commits: merges(5) });
  assert.equal(ausgabe, "bauen=nein");
  assert.ok(zeilen.includes("Staging übersprungen: 5 von 30 Merges"));
});

test("Ohne gebauten Lauf baut er, statt zu ueberspringen", async () => {
  const { ausgabe, zeilen } = await entscheiden({ laeufe: [], commits: merges(1) });
  assert.equal(ausgabe, "bauen=ja");
  assert.ok(zeilen.includes("Staging wird gebaut: unklar"));
});

test("Antwortet GitHub nicht mit 200, baut er, statt zu ueberspringen", async () => {
  const { ausgabe, zeilen } = await entscheiden({ laufStatus: 500, commits: merges(1) });
  assert.equal(ausgabe, "bauen=ja");
  assert.ok(zeilen.includes("Staging wird gebaut: unklar"));
});

test("Fehlen die Dateien eines Merges, baut er, statt zu ueberspringen", async () => {
  const { ausgabe } = await entscheiden({ commits: [{ sha: sha(7), pfade: null }] });
  assert.equal(ausgabe, "bauen=ja");
});

function uebersprungene(anzahl) {
  return Array.from({ length: anzahl }, (_leer, nummer) =>
    lauf(1000 + nummer, sha(5000 + nummer), [{ name: "Staging abwarten und prüfen", conclusion: "skipped" }]),
  );
}

test("Der gebaute Lauf auf der dritten Seite wird gefunden", async () => {
  const { ausgabe, zeilen } = await entscheiden({ laeufe: [...uebersprungene(230), GEBAUT], commits: merges(3) });
  assert.equal(ausgabe, "bauen=nein");
  assert.ok(zeilen.includes("Staging übersprungen: 3 von 30 Merges"));
});

test("Liegt der gebaute Lauf jenseits der Obergrenze, baut er, statt zu ueberspringen", async () => {
  const { ausgabe, zeilen } = await entscheiden({ laeufe: [...uebersprungene(600), GEBAUT], commits: merges(3) });
  assert.equal(ausgabe, "bauen=ja");
  assert.ok(zeilen.includes("Staging wird gebaut: unklar"));
});
