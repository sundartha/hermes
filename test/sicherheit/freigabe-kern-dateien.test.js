import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

import { laufBefunde } from "../../tools/freigabe.mjs";

const WURZEL = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const LETZTER_MASTER_STAND_MIT_ZWEIG_SCHRANKE = "d496d166c57b089bfb35e783fa5dcc3386a800e1";
const FREIGABE = "tools/freigabe.mjs";
const GITHUB = "tools/github.mjs";
const FREIGABE_WORKFLOW = ".github/workflows/freigabe.yml";
const PR = 7351;
const ANDERER_PR = 7400;
const PRUEFER = "sundartha-pruefer[bot]";
const ANTONIO = "Antonio20045";
const JONAS = "jonas986";
const BAU_AGENT = { login: "sundartha-agent[bot]" };
const UNBEKANNTER_STAND = "f".repeat(40);
const ANDERER_EINTRAG = "e".repeat(40);
const KI_URTEIL_FEHLT = /Es fehlt das KI-Urteil/;
const ZWEIG_SCHRANKE = /Prüfregel auf Branch/;

const stand = {};
let ordner;
let vorherCwd;

function git(...argumente) {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...argumente], { cwd: ordner, encoding: "utf8" }).trim();
}

function schreibe(dateien) {
  for (const [pfad, inhalt] of Object.entries(dateien)) {
    mkdirSync(join(ordner, dirname(pfad)), { recursive: true });
    writeFileSync(join(ordner, pfad), inhalt);
  }
}

function commit(nachricht, dateien = {}) {
  schreibe(dateien);
  git("add", "-A");
  git("commit", "-q", "--allow-empty", "-m", nachricht);
  return git("rev-parse", "HEAD");
}

function zielMit(name, dateien, entfernen = []) {
  git("checkout", "-q", "-b", name, stand.alt);
  for (const pfad of entfernen) git("rm", "-q", pfad);
  return commit(name, dateien);
}

function bausteine(baustein) {
  return JSON.stringify({ bausteine: [{ baustein, quellen: ["src/a.js"] }] });
}

function unterdrueckungen(anzahl) {
  return JSON.stringify({ "src/a.js": { "hermes/keine-kommentare": { count: anzahl } } });
}

before(() => {
  vorherCwd = process.cwd();
  ordner = mkdtempSync(join(tmpdir(), "freigabe-kern-"));
  const alteFassung = execFileSync("git", ["show", `${LETZTER_MASTER_STAND_MIT_ZWEIG_SCHRANKE}:${FREIGABE}`], { cwd: WURZEL, encoding: "utf8" });
  const neueFassung = readFileSync(join(WURZEL, FREIGABE), "utf8");
  git("init", "-q", "-b", "master");
  stand.alt = commit("alt", {
    [FREIGABE]: alteFassung,
    [GITHUB]: "export const ALT = 1;\n",
    [FREIGABE_WORKFLOW]: "name: Freigabe\n",
    ".github/workflows/ci.yml": "name: CI\n",
    "tools/bausteine.json": bausteine("a"),
    "eslint-suppressions.json": unterdrueckungen(1),
    "tools/basis/zeitglieder-bestand.json": "{}\n",
  });
  stand.neu = zielMit("neu", { [FREIGABE]: neueFassung });
  stand.andere = zielMit("andere", { [FREIGABE]: "export const ANDERE_FASSUNG = 1;\n" });
  stand.ohne = zielMit("ohne", {}, [FREIGABE]);
  git("checkout", "-q", "-b", "paket", stand.alt);
  stand.kopf = commit("kopf", {
    [FREIGABE]: `${alteFassung}export const GEAENDERT = 1;\n`,
    [GITHUB]: "export const NEU = 1;\n",
    [FREIGABE_WORKFLOW]: "name: Freigabe neu\n",
    ".github/workflows/ci.yml": "name: CI neu\n",
    ".github/actions/einrichten/action.yml": "name: einrichten\n",
    "eslint.config.js": "export default [];\n",
    "gitleaks.toml": "title = \"x\"\n",
    "CLAUDE.md": "# Hermes\n",
    ".claude/agents/pruefer.md": "# Prüfer\n",
    "tools/eslint-rules/neu.js": "export default {};\n",
    "tools/pruefen.mjs": "export const X = 1;\n",
    "tools/bausteine.json": bausteine("b"),
    "eslint-suppressions.json": unterdrueckungen(2),
    "tools/basis/zeitglieder-bestand.json": JSON.stringify({ "test/a.test.js": 1 }),
  });
  git("checkout", "-q", "-b", "seite", stand.alt);
  commit("seite", { "docs/seite.md": "seite\n" });
  git("checkout", "-q", "paket");
  git("merge", "-q", "--no-ff", "-m", "merge seite", "seite");
  stand.kopfMitMerge = git("rev-parse", "HEAD");
  process.chdir(ordner);
});

after(() => {
  process.chdir(vorherCwd);
  rmSync(ordner, { recursive: true, force: true });
});

function urteil(login, kopf, state = "APPROVED") {
  return { user: { login }, state, commit_id: kopf, body: "PASS" };
}

function geaendert(...pfade) {
  return pfade.map((pfad) => ({ status: "M", pfad }));
}

function queue(eintraege, vorne = []) {
  return {
    queueEintraege: async () => eintraege,
    liegtVor: async (sha) => vorne.includes(sha),
    notAus: async () => [],
    offenePRs: async () => [],
    pull: async (nummer) => ({ number: nummer, labels: [] }),
    dateienVon: async () => [],
  };
}

function lauf({ pfade, urteile, ziel, branch = "paket/8000-x", imQueue = false, quellen = queue([]), kopf = stand.kopf }) {
  const pull = { number: PR, title: "Freigabe", head: { sha: kopf, ref: branch }, base: { ref: "master" }, user: BAU_AGENT, labels: [] };
  const reviews = urteile(kopf);
  return laufBefunde({ pull, reviews, dateien: geaendert(...pfade), imQueue, basis: stand.alt, kopf, ziel, quellen });
}

const nurPruefer = (kopf) => [urteil(PRUEFER, kopf)];
const prueferUndAntonio = (kopf) => [urteil(PRUEFER, kopf), urteil(ANTONIO, kopf)];

function verlangtAntonio(befunde, pfad) {
  const treffer = befunde.some((zeile) => zeile.includes(pfad) && zeile.includes(ANTONIO));
  assert.ok(treffer, `erwartet: eine Meldung nennt ${pfad} und ${ANTONIO}, bekommen: ${JSON.stringify(befunde)}`);
}

const PRUEFREGEL_DATEIEN = [
  [".github/workflows/ci.yml", ".github/actions/einrichten/action.yml"],
  ["eslint.config.js", "gitleaks.toml", "CLAUDE.md"],
  [".claude/agents/pruefer.md", "tools/eslint-rules/neu.js"],
  ["tools/bausteine.json", "tools/pruefen.mjs"],
  ["eslint-suppressions.json", "tools/basis/zeitglieder-bestand.json"],
];

for (const imQueue of [false, true]) {
  const ort = imQueue ? "in der Merge-Queue" : "am PR";
  for (const pfade of PRUEFREGEL_DATEIEN) {
    test(`SG-21 Prüfregel-Änderung ${pfade.join(", ")} auf paket/* ist ${ort} mit dem KI-Urteil grün`, async () => {
      const befunde = await lauf({ pfade, urteile: nurPruefer, ziel: stand.neu, branch: "paket/7214-karte", imQueue });
      assert.deepEqual(befunde, [], `erwartet: Prüfregel- und Workflow-Änderungen ohne Kern-Datei bestehen mit dem Approve von ${PRUEFER}`);
    });
  }
}

test("SG-21 eine Prüfregel-Änderung auf paket/* nennt nirgends mehr die Zweig-Schranke", async () => {
  const befunde = await lauf({ pfade: ["eslint.config.js"], urteile: () => [], ziel: stand.neu });
  assert.doesNotMatch(befunde.join("\n"), ZWEIG_SCHRANKE, "erwartet: keine Meldung „Prüfregel auf Branch“ mehr");
  assert.equal(befunde.length, 1, `erwartet: nur das fehlende KI-Urteil, bekommen: ${JSON.stringify(befunde)}`);
  assert.match(befunde[0], KI_URTEIL_FEHLT);
});

test("SG-21 eine Prüfregel-Änderung ohne KI-Urteil auf dem Kopf bleibt rot, auch mit Approve auf einem älteren Stand", async () => {
  const veraltet = await lauf({ pfade: [".github/workflows/ci.yml"], urteile: () => [urteil(PRUEFER, stand.alt)], ziel: stand.neu, imQueue: true });
  assert.equal(veraltet.length, 1, `erwartet: nur das fehlende KI-Urteil, bekommen: ${JSON.stringify(veraltet)}`);
  assert.match(veraltet[0], KI_URTEIL_FEHLT);
});

for (const [pfad, branch] of [[FREIGABE, "paket/8000-x"], [FREIGABE_WORKFLOW, "system/8001-x"], [GITHUB, "dependabot/github_actions/x"]]) {
  for (const imQueue of [false, true]) {
    test(`SG-21 Kern-Datei ${pfad} auf ${branch} ${imQueue ? "in der Queue" : "am PR"}: nur das KI-Urteil ist rot, mit Antonios Approve grün`, async () => {
      const ohneAntonio = await lauf({ pfade: [pfad], urteile: nurPruefer, ziel: stand.neu, branch, imQueue });
      verlangtAntonio(ohneAntonio, pfad);
      const mitAntonio = await lauf({ pfade: [pfad], urteile: prueferUndAntonio, ziel: stand.neu, branch, imQueue });
      assert.doesNotMatch(mitAntonio.join("\n"), new RegExp(`${ANTONIO}|Prüfregel`), "erwartet: mit Antonios Approve auf dem Kopf keine Kern-Meldung");
    });
  }
}

test("SG-21 Dependabot hebt eine Action in freigabe.yml: braucht Antonios Approve", async () => {
  const befunde = await lauf({ pfade: [FREIGABE_WORKFLOW], urteile: nurPruefer, ziel: stand.neu, branch: "dependabot/github_actions/actions/checkout-5" });
  verlangtAntonio(befunde, FREIGABE_WORKFLOW);
});

test("SG-21 Kern-Datei: Approve von Jonas oder Antonio auf einem früheren Stand zählt nicht als Antonios Approve", async () => {
  const nurJonas = await lauf({ pfade: [GITHUB], urteile: (kopf) => [urteil(JONAS, kopf)], ziel: stand.neu, branch: "system/8001-x" });
  verlangtAntonio(nurJonas, GITHUB);
  const antonioAlt = await lauf({ pfade: [FREIGABE], urteile: (kopf) => [urteil(PRUEFER, kopf), urteil(ANTONIO, stand.alt)], ziel: stand.neu });
  verlangtAntonio(antonioAlt, FREIGABE);
});

test("SG-21 Kern-Datei: ein späteres „Änderungen erbeten“ von Antonio hebt sein Approve auf", async () => {
  const urteile = (kopf) => [urteil(PRUEFER, kopf), urteil(ANTONIO, kopf), urteil(ANTONIO, kopf, "CHANGES_REQUESTED")];
  verlangtAntonio(await lauf({ pfade: [FREIGABE], urteile, ziel: stand.neu }), FREIGABE);
});

test("SG-21 Kern-Datei nur mit Antonios Approve auf dem Kopf ist grün, sein Approve zählt auch als KI-Urteil", async () => {
  const befunde = await lauf({ pfade: [FREIGABE, GITHUB], urteile: (kopf) => [urteil(ANTONIO, kopf)], ziel: stand.neu });
  assert.deepEqual(befunde, [], "erwartet: Antonios Approve auf dem Kopf genügt für Kern-Dateien");
});

test("SG-21 Kern-Datei ohne jedes Urteil: es fehlen das KI-Urteil und Antonios Approve", async () => {
  const befunde = await lauf({ pfade: [FREIGABE], urteile: () => [], ziel: stand.alt });
  assert.ok(befunde.some((zeile) => KI_URTEIL_FEHLT.test(zeile)), "erwartet: „Es fehlt das KI-Urteil“");
  verlangtAntonio(befunde, FREIGABE);
});

test("SG-21 am PR mit der alten Fassung am Zielstand genügt das KI-Urteil (PR zu diesem Issue)", async () => {
  const befunde = await lauf({ pfade: [FREIGABE, GITHUB], urteile: nurPruefer, ziel: stand.alt, branch: "paket/7351-freigabe" });
  assert.deepEqual(befunde, [], "erwartet: Zielstand mit alter Fassung, KI-Urteil auf dem Kopf → grün ohne Antonio");
});

test("SG-21 die Ausnahme gilt nur am Zielstand: Abzweig alt, Ziel neu ist rot", async () => {
  const befunde = await lauf({ pfade: [FREIGABE], urteile: nurPruefer, ziel: stand.neu });
  verlangtAntonio(befunde, FREIGABE);
});

test("SG-21 die neue Fassung von tools/freigabe.mjs gilt nicht als alte Fassung", async () => {
  for (const imQueue of [false, true]) {
    verlangtAntonio(await lauf({ pfade: [GITHUB], urteile: nurPruefer, ziel: stand.neu, imQueue }), GITHUB);
  }
});

test("SG-21 eine andere Fassung, eine fehlende Datei oder ein unbekannter Zielstand verlangen Antonios Approve", async () => {
  for (const imQueue of [false, true]) {
    verlangtAntonio(await lauf({ pfade: [FREIGABE], urteile: nurPruefer, ziel: stand.andere, imQueue }), FREIGABE);
    verlangtAntonio(await lauf({ pfade: [FREIGABE], urteile: nurPruefer, ziel: stand.ohne, imQueue }), FREIGABE);
    verlangtAntonio(await lauf({ pfade: [FREIGABE], urteile: nurPruefer, ziel: undefined, imQueue }), FREIGABE);
  }
});

test("SG-21 ein nicht lesbarer Zielstand lässt den Kern-PR ohne Antonios Approve nicht durch", async () => {
  for (const imQueue of [false, true]) {
    let befunde;
    try {
      befunde = await lauf({ pfade: [FREIGABE], urteile: nurPruefer, ziel: UNBEKANNTER_STAND, imQueue });
    } catch {
      continue;
    }
    verlangtAntonio(befunde, FREIGABE);
  }
});

test("SG-21 Queue, alte Fassung am Ziel, allein auf dem Zielstand: grün mit dem KI-Urteil", async () => {
  const allein = [queue([]), queue([{ pr: PR, sha: stand.kopf }], [stand.kopf]), queue([{ pr: ANDERER_PR, sha: ANDERER_EINTRAG }], [])];
  for (const quellen of allein) {
    const befunde = await lauf({ pfade: [FREIGABE], urteile: nurPruefer, ziel: stand.alt, imQueue: true, quellen });
    assert.deepEqual(befunde, [], "erwartet: allein auf der alten Basis genügt das KI-Urteil");
  }
});

test("SG-21 Queue, alte Fassung am Ziel, ein anderer Eintrag liegt vor dem Gruppenkopf: rot, mit Antonios Approve grün", async () => {
  const dahinter = queue([{ pr: PR, sha: stand.kopf }, { pr: ANDERER_PR, sha: ANDERER_EINTRAG }], [stand.kopf, ANDERER_EINTRAG]);
  verlangtAntonio(await lauf({ pfade: [FREIGABE], urteile: nurPruefer, ziel: stand.alt, imQueue: true, quellen: dahinter }), FREIGABE);
  const mitAntonio = await lauf({ pfade: [FREIGABE], urteile: prueferUndAntonio, ziel: stand.alt, imQueue: true, quellen: dahinter });
  assert.deepEqual(mitAntonio, [], "erwartet: Antonios Approve auf dem Kopf ersetzt das Alleinstehen");
});

test("SG-21 Queue mit Merge-Commit im Zweig: anderer Eintrag davor rot, allein grün", async () => {
  const dahinter = queue([{ pr: ANDERER_PR, sha: ANDERER_EINTRAG }], [ANDERER_EINTRAG]);
  const rot = await lauf({ pfade: [FREIGABE], urteile: nurPruefer, ziel: stand.alt, imQueue: true, quellen: dahinter, kopf: stand.kopfMitMerge });
  verlangtAntonio(rot, FREIGABE);
  const allein = queue([{ pr: PR, sha: stand.kopfMitMerge }], [stand.kopfMitMerge]);
  const gruen = await lauf({ pfade: [FREIGABE], urteile: nurPruefer, ziel: stand.alt, imQueue: true, quellen: allein, kopf: stand.kopfMitMerge });
  assert.deepEqual(gruen, [], "erwartet: ein Merge-Commit im eigenen Zweig ändert nichts am Alleinstehen");
});

test("SG-21 Queue, alte Fassung am Ziel: scheitert das Lesen der Einträge oder ein Vergleich, ist Antonios Approve Pflicht", async () => {
  const kaputt = [
    { queueEintraege: async () => { throw new Error("HTTP 502"); }, liegtVor: async () => false },
    { queueEintraege: async () => [{ pr: ANDERER_PR, sha: ANDERER_EINTRAG }], liegtVor: async () => { throw new Error("HTTP 404"); } },
  ];
  for (const quellen of kaputt) {
    verlangtAntonio(await lauf({ pfade: [FREIGABE], urteile: nurPruefer, ziel: stand.alt, imQueue: true, quellen }), FREIGABE);
  }
});

test("SG-21 src/ kommt weiter nur vom Bau-Agenten, auch neben einer Kern-Datei mit Antonios Approve", async () => {
  const pull = { number: PR, title: "x", head: { sha: stand.kopf, ref: "paket/8000-x" }, base: { ref: "master" }, user: { login: ANTONIO }, labels: [] };
  const befunde = await laufBefunde({ pull, reviews: prueferUndAntonio(stand.kopf), dateien: geaendert("src/server.js", FREIGABE), imQueue: false, basis: stand.alt, kopf: stand.kopf, ziel: stand.neu, quellen: queue([]) });
  assert.equal(befunde.length, 1, `erwartet: nur die Herkunftsregel, bekommen: ${JSON.stringify(befunde)}`);
  assert.match(befunde[0], /nur vom Bau-Agenten/);
});
