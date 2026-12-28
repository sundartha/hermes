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

test("29 Merges nur Zaehler: Lauf ist gruen, baut nicht und nennt 29 von 30", async () => {
  const { exit, zeilen, ausgabe } = await entscheiden({ commits: merges(29) });
  assert.equal(exit, 0);
  assert.equal(ausgabe, "bauen=nein");
  assert.ok(zeilen.includes("Staging übersprungen: 29 von 30 Merges"));
});

test("der 30. Merge loest den Bau aus", async () => {
  const { exit, zeilen, ausgabe } = await entscheiden({ commits: merges(30) });
  assert.equal(exit, 0);
  assert.equal(ausgabe, "bauen=ja");
  assert.ok(zeilen.includes("Staging wird gebaut: schwelle"));
});

test("Handstart baut immer, auch ohne Merge seit dem letzten Stand", async () => {
  const { ausgabe, zeilen } = await entscheiden({ ereignis: "workflow_dispatch", commits: [] });
  assert.equal(ausgabe, "bauen=ja");
  assert.ok(zeilen.includes("Staging wird gebaut: anlass"));
});

test("Nachtlauf baut immer, auch ohne Merge seit dem letzten Stand", async () => {
  const { ausgabe, zeilen } = await entscheiden({ ereignis: "schedule", commits: [] });
  assert.equal(ausgabe, "bauen=ja");
  assert.ok(zeilen.includes("Staging wird gebaut: anlass"));
});

for (const pfad of [
  "src/telephony/adapters/telnyx/voice.js",
  "src/anrufe/routen/voice.ts",
  "src/elevenlabs/convai.ts",
  "src/elevenlabs/agent-stimme.ts",
  "scripts/anruf-probe/lauf.mjs",
]) {
  test(`Merge an ${pfad} baut sofort, auch bei 1 von 30`, async () => {
    const { ausgabe, zeilen } = await entscheiden({ commits: merges(1, ["README.md", pfad]) });
    assert.equal(ausgabe, "bauen=ja");
    assert.ok(zeilen.includes("Staging wird gebaut: pfade"));
  });
}

for (const pfad of [
  "src/telephony/adapters/telnyx/voice.js",
  "src/routes/stripe-webhook.ts",
  "src/mcp/routen/mcp.js",
  "src/kundenkonto/routen/api-onboard.js",
  "src/kundenkonto/request-tenant.js",
  "src/elevenlabs/convai.ts",
  "src/consult/consult-raised.ts",
  "src/anrufe/routen/voice.ts",
  "src/begriffe/sip-call-id.ts",
  "src/utils/ergebnis-oder-null.ts",
  "src/nummern/inbound-trunk-beleg.ts",
  "src/nummern/nummern-port.ts",
  "src/nummern/nummern-registrierung.ts",
  "scripts/anruf-probe/anrufer.mjs",
]) {
  test(`Sofortbau: ein einzelner Merge nur an ${pfad} baut Staging sofort`, () => {
    assert.deepEqual(stagingBauen({ ereignis: "push", merges: [[pfad]] }), { bauen: true, bauart: "pfade" });
  });
}

test("Sofortbau: ein einzelner Merge nur an einem anderen Kleinhelfer unter src/utils/ baut nicht sofort", () => {
  assert.deepEqual(stagingBauen({ ereignis: "push", merges: [["src/utils/zeitquelle.ts"]] }), { bauen: false, anzahl: 1 });
});

test("Merges nur an ausgenommenen Pfaden zaehlen nicht", async () => {
  const nurAusgenommen = [
    ...merges(10, ["docs/x.md"]).map((eintrag, nummer) => ({ ...eintrag, sha: sha(100 + nummer) })),
    ...merges(10, ["test/a.test.js", "apps/web/test/b.test.js"]).map((eintrag, nummer) => ({ ...eintrag, sha: sha(200 + nummer) })),
    ...merges(10, [".github/workflows/ci.yml", "notiz.md"]).map((eintrag, nummer) => ({ ...eintrag, sha: sha(300 + nummer) })),
  ];
  const { ausgabe, zeilen } = await entscheiden({ commits: [...merges(29), ...nurAusgenommen] });
  assert.equal(ausgabe, "bauen=nein");
  assert.ok(zeilen.includes("Staging übersprungen: 29 von 30 Merges"));
});

test("30 Merges nur an ausgenommenen Pfaden bauen nie allein deswegen", async () => {
  const { ausgabe, zeilen } = await entscheiden({ commits: merges(30, ["docs/x.md"]) });
  assert.equal(ausgabe, "bauen=nein");
  assert.ok(zeilen.includes("Staging übersprungen: 0 von 30 Merges"));
});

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

test("21 uebersprungene Laeufe nach dem Bau: gezaehlt wird trotzdem ab dem Bau, 21 von 30", async () => {
  const { ausgabe, zeilen } = await entscheiden({ laeufe: [...uebersprungene(21), GEBAUT], commits: merges(21) });
  assert.equal(ausgabe, "bauen=nein");
  assert.ok(zeilen.includes("Staging übersprungen: 21 von 30 Merges"));
});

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

test("Markdown auf oberster Ebene und tief darunter zaehlt nicht", async () => {
  const ausgenommen = [
    ...merges(5, ["a.md"]).map((eintrag, nummer) => ({ ...eintrag, sha: sha(400 + nummer) })),
    ...merges(5, ["docs/a/b.md", "x/y/z.md"]).map((eintrag, nummer) => ({ ...eintrag, sha: sha(500 + nummer) })),
  ];
  const { ausgabe, zeilen } = await entscheiden({ commits: [...merges(2), ...ausgenommen] });
  assert.equal(ausgabe, "bauen=nein");
  assert.ok(zeilen.includes("Staging übersprungen: 2 von 30 Merges"));
});

test("Ein langer Pfad mit vielen Sternen im Muster wird ohne Verzoegerung ausgewertet und zaehlt", async () => {
  const lang = "a/".repeat(2000) + "a".repeat(5000) + ".md.js";
  const { ausgabe, zeilen } = await entscheiden({ commits: [...merges(1, [lang]), ...merges(2, ["a.mdx"]).map((eintrag, nummer) => ({ ...eintrag, sha: sha(600 + nummer) }))] });
  assert.equal(ausgabe, "bauen=nein");
  assert.ok(zeilen.includes("Staging übersprungen: 3 von 30 Merges"));
});
