import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { parse } from "yaml";

import { FREMDER_AUTOR, TEST_COMMIT_TITEL, gitStand } from "../helpers/testschutz-test-commit-stand.mjs";

const WERKZEUG = new URL("../../tools/src-herkunft.mjs", import.meta.url);
const WORKFLOW = new URL("../../.github/workflows/src-herkunft.yml", import.meta.url);
const REPO = "sundartha/hermes";
const PR = 7900;
const BASIS = "b".repeat(40);
const KOPF = "c".repeat(40);
const BOT = "sundartha-agent[bot]";
const BOT_MAIL = "340129717+sundartha-agent[bot]@users.noreply.github.com";
const FREMDE_MAIL = "jonas@example.org";
const FREMDER = "jonas986";
const ZWEIG = "paket/7900-h1";
const KURZE_SHA_LAENGE = 7;
const TEST_COMMIT = "1".repeat(40);
const BAU_COMMIT = "2".repeat(40);
const DOKU_COMMIT = "3".repeat(40);

async function werkzeug() {
  assert.ok(existsSync(WERKZEUG), "erwartet: tools/src-herkunft.mjs prüft, dass Code unter src/ nur vom Bausystem kommt");
  return import("../../tools/src-herkunft.mjs");
}

function kurz(sha) {
  return sha.slice(0, KURZE_SHA_LAENGE);
}

function botCommit(sha) {
  return { sha, autorName: BOT, autorMail: BOT_MAIL, committerMail: BOT_MAIL };
}

function pull({ oeffner = BOT, kopfRepo = REPO } = {}) {
  return { number: PR, user: { login: oeffner }, head: { ref: ZWEIG, sha: KOPF, repo: { full_name: kopfRepo } }, base: { ref: "master", sha: BASIS } };
}

function push(after, login, minute) {
  return { activity_type: "push", before: "0".repeat(40), after, actor: { login }, timestamp: `2026-12-12T10:${String(minute).padStart(2, "0")}:00Z` };
}

function quellen({
  commits = [botCommit(TEST_COMMIT), botCommit(BAU_COMMIT)],
  dateien = { [TEST_COMMIT]: ["test/sicherheit/x.test.js", "src/config.ts"], [BAU_COMMIT]: ["src/config.ts"], [DOKU_COMMIT]: ["docs/x.md"] },
  pushes = [push(TEST_COMMIT, BOT, 1), push(BAU_COMMIT, BOT, 2)],
  pr = pull(),
  enthaelt = (commit, after) => commit === after || (commit === TEST_COMMIT && after === BAU_COMMIT),
} = {}) {
  return {
    pull: async () => pr,
    commits: () => commits,
    eigeneDateien: (sha) => dateien[sha] ?? [],
    pushes: async () => pushes,
    enthaelt: async (commit, after) => enthaelt(commit, after),
  };
}

async function befunde(quellenFuerLauf, stand = { basis: BASIS, kopf: KOPF }) {
  const { srcHerkunftBefunde } = await werkzeug();
  return srcHerkunftBefunde({ repo: REPO, pr: PR, ...stand, quellen: quellenFuerLauf });
}

function fehlschlag(text) {
  return () => {
    throw new Error(text);
  };
}

test("SG-21 Bausystem-PR: alle src/-Commits vom Bot geschrieben und gepusht → grün beim ersten Lauf, ohne Approve", async () => {
  assert.deepEqual(await befunde(quellen()), [], "erwartet: ein PR des Bausystems ist ohne Befund");
});

test("SG-21 fremder Autor ändert src/ → rot mit kurzem SHA und Grund", async () => {
  const commit = { sha: BAU_COMMIT, autorMail: FREMDE_MAIL, committerMail: BOT_MAIL };
  const gefunden = await befunde(quellen({ commits: [botCommit(TEST_COMMIT), commit] }));
  assert.equal(gefunden.length, 1, "erwartet: genau ein Befund für den fremden src/-Commit");
  assert.match(gefunden[0], new RegExp(kurz(BAU_COMMIT)), "erwartet: der Befund nennt den Commit mit kurzem SHA");
  assert.match(gefunden[0], /src\//);
  assert.match(gefunden[0], /Bausystem/);
});

test("SG-21 fremder Committer (Rebase einer Sitzung) ändert src/ → rot", async () => {
  const commit = { sha: BAU_COMMIT, autorMail: BOT_MAIL, committerMail: "engineer@openclaw.local" };
  const gefunden = await befunde(quellen({ commits: [botCommit(TEST_COMMIT), commit] }));
  assert.equal(gefunden.length, 1, "erwartet: ein Committer, der nicht der Bot ist, macht den Check rot");
  assert.match(gefunden[0], new RegExp(kurz(BAU_COMMIT)));
});

test("SG-21 Commit mit Bot-Mail, aber von einem anderen Konto gepusht → rot und nennt den Pusher", async () => {
  const gefunden = await befunde(quellen({ pushes: [push(TEST_COMMIT, BOT, 1), push(BAU_COMMIT, FREMDER, 2)] }));
  assert.equal(gefunden.length, 1, "erwartet: die frei wählbare Commit-Mail reicht nicht, der Push muss vom Bot kommen");
  assert.match(gefunden[0], new RegExp(kurz(BAU_COMMIT)));
  assert.match(gefunden[0], new RegExp(FREMDER), "erwartet: der Befund nennt das Konto, das gepusht hat");
});

test("SG-21 zählt der früheste Push, der den Commit enthält: zuerst fremd, später vom Bot erneut gepusht → rot", async () => {
  const pushes = [push(TEST_COMMIT, BOT, 1), push(BAU_COMMIT, FREMDER, 2), push(BAU_COMMIT, BOT, 3)];
  const gefunden = await befunde(quellen({ pushes }));
  assert.equal(gefunden.length, 1, "erwartet: ein späterer Push des Bots wäscht einen fremden Push nicht rein");
  assert.match(gefunden[0], new RegExp(kurz(BAU_COMMIT)));
});

test("SG-21 PR nicht vom Bausystem geöffnet, Commits vom Bot → rot und nennt den Öffner", async () => {
  const gefunden = await befunde(quellen({ pr: pull({ oeffner: FREMDER }) }));
  assert.ok(gefunden.length >= 1, "erwartet: ein PR, den nicht das Bausystem geöffnet hat, ist bei src/-Änderung rot");
  assert.ok(gefunden.some((zeile) => zeile.includes(FREMDER)), "erwartet: der Befund nennt das Konto, das den PR geöffnet hat");
});

test("SG-21 PR aus einem Fork mit Bot-Mail → rot mit Grund Fork", async () => {
  const gefunden = await befunde(quellen({ pr: pull({ kopfRepo: "fremd/hermes" }) }));
  assert.ok(gefunden.length >= 1, "erwartet: ein Fork-PR mit src/-Änderung ist rot");
  assert.ok(gefunden.some((zeile) => /Fork/.test(zeile)), "erwartet: der Befund nennt den Fork als Grund");
});

test("SG-21 kein Push für einen src/-Commit gefunden → rot", async () => {
  const gefunden = await befunde(quellen({ pushes: [], enthaelt: () => false }));
  assert.ok(gefunden.length >= 1, "erwartet: ohne gefundenen Push ist der Check fail-closed rot");
  assert.ok(gefunden.some((zeile) => zeile.includes(kurz(BAU_COMMIT))), "erwartet: der Befund nennt den Commit ohne Push");
});

test("SG-21 Lesefehler macht den Check nie grün: Aktivität, PR, Vorfahren-Abfrage und git", async (t) => {
  const faelle = [
    ["Aktivität nicht lesbar", quellen(), { pushes: async () => fehlschlag("GitHub /activity: HTTP 502")() }],
    ["PR nicht lesbar", quellen(), { pull: async () => fehlschlag("GitHub /pulls/7900: HTTP 404")() }],
    ["Vorfahren-Abfrage scheitert", quellen(), { enthaelt: async () => fehlschlag("GitHub /compare: HTTP 500")() }],
    ["git rev-list scheitert", quellen(), { commits: fehlschlag("git rev-list: Exit 128") }],
    ["git diff-tree scheitert", quellen(), { eigeneDateien: fehlschlag("git diff-tree: Exit 128") }],
  ];
  for (const [name, grundlage, ersatz] of faelle) {
    await t.test(name, async () => {
      const gefunden = await befunde({ ...grundlage, ...ersatz });
      assert.ok(gefunden.length >= 1, `erwartet: ${name} → rot mit Grund, nicht grün`);
    });
  }
});

test("SG-21 ohne bestimmbaren Kopf ist der Check immer rot, auch ohne src/-Änderung", async () => {
  const gefunden = await befunde(quellen({ commits: [botCommit(DOKU_COMMIT)] }), { basis: BASIS, kopf: undefined });
  assert.ok(gefunden.length >= 1, "erwartet: fehlt der Kopf des PRs, ist der Check rot");
  assert.ok(gefunden.some((zeile) => /Kopf/.test(zeile)), "erwartet: der Befund nennt den fehlenden Kopf als Grund");
});

test("SG-21 PR ohne src/-Änderung ist für jedes Konto grün, auch aus einem Fork", async () => {
  const fremd = { sha: DOKU_COMMIT, autorMail: FREMDE_MAIL, committerMail: FREMDE_MAIL };
  const ohneSrc = quellen({ commits: [fremd], pushes: [push(DOKU_COMMIT, FREMDER, 1)], pr: pull({ oeffner: FREMDER, kopfRepo: "fremd/hermes" }) });
  assert.deepEqual(await befunde(ohneSrc), [], "erwartet: Änderungen nur unter docs/ brauchen keine Herkunft vom Bausystem");
});

test("SG-21 Commits ohne eigene src/-Änderung werden nicht geprüft, auch wenn sie fremd sind", async () => {
  const fremd = { sha: DOKU_COMMIT, autorMail: FREMDE_MAIL, committerMail: FREMDE_MAIL };
  const gemischt = quellen({
    commits: [botCommit(TEST_COMMIT), fremd, botCommit(BAU_COMMIT)],
    pushes: [push(TEST_COMMIT, BOT, 1), push(DOKU_COMMIT, FREMDER, 2), push(BAU_COMMIT, BOT, 3)],
    enthaelt: (commit, after) => commit === after || (commit === TEST_COMMIT && after !== TEST_COMMIT),
  });
  assert.deepEqual(await befunde(gemischt), [], "erwartet: ein fremder Commit nur unter docs/ macht den Check nicht rot");
});

test("SG-21 der Workflow src-Herkunft läuft am PR auf master und in der Merge-Schlange, mit knappen Rechten und ohne Ausweg am PR", () => {
  assert.ok(existsSync(WORKFLOW), "erwartet: .github/workflows/src-herkunft.yml startet die Prüfung");
  const text = readFileSync(WORKFLOW, "utf8");
  const workflow = parse(text);
  assert.deepEqual(workflow.on.pull_request.types, ["opened", "reopened", "synchronize"]);
  const prZiele = workflow.on.pull_request.branches ?? [];
  const nurMaster = prZiele.join() === "master" || /github\.event\.pull_request\.base\.ref == 'master'/.test(text);
  assert.ok(nurMaster, "erwartet: am PR läuft die Prüfung für PRs auf master");
  assert.deepEqual(workflow.on.merge_group.types, ["checks_requested"]);
  assert.equal(workflow.on.pull_request_review, undefined, "erwartet: kein Lauf bei Reviews, ein Approve spielt keine Rolle");
  assert.deepEqual(workflow.permissions, {});
  const jobs = Object.values(workflow.jobs);
  assert.equal(jobs.length, 1);
  const [job] = jobs;
  assert.equal(job.name, "src-Herkunft");
  assert.deepEqual(job.permissions, { contents: "read", "pull-requests": "read" });
  const checkout = job.steps.find(({ uses }) => uses?.startsWith("actions/checkout@"));
  assert.equal(checkout.with["fetch-depth"], 0);
  assert.equal(checkout.with["persist-credentials"], false);
  const lauf = job.steps.find(({ run }) => run?.includes("tools/src-herkunft.mjs"));
  assert.ok(lauf, "erwartet: ein Schritt führt tools/src-herkunft.mjs aus");
  assert.ok(lauf.run.includes("GITHUB_STEP_SUMMARY"), "erwartet: die Ausgabe steht auch in der Zusammenfassung des Jobs");
  assert.doesNotMatch(lauf.run, /GITHUB_EVENT_NAME|pull_request|\|\|\s*true|exit 0/, "erwartet: kein Ausweg, ein Befund ist am PR wie in der Merge-Schlange rot");
  assert.equal(lauf["continue-on-error"], undefined);
  assert.equal(job["continue-on-error"], undefined);
});

test("SG-21 der Lauf in Actions ohne bestimmbaren Kopf endet rot, bevor er GitHub fragt", async () => {
  await werkzeug();
  const ordner = mkdtempSync(join(tmpdir(), "src-herkunft-kopf-"));
  const git = (...argumente) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...argumente], { cwd: ordner, encoding: "utf8" });
  git("init", "-q", "-b", "master");
  writeFileSync(join(ordner, "start.txt"), "start");
  git("add", "-A");
  git("commit", "-q", "-m", "start");
  const ereignisDatei = join(ordner, "..", `${basename(ordner)}-ereignis.json`);
  writeFileSync(ereignisDatei, JSON.stringify({ pull_request: { number: PR, base: { sha: BASIS } } }));
  const lauf = spawnSync(process.execPath, [fileURLToPath(WERKZEUG)], {
    cwd: ordner,
    encoding: "utf8",
    env: { ...process.env, GITHUB_EVENT_PATH: ereignisDatei, GITHUB_REPOSITORY: REPO, GITHUB_TOKEN: "", GITHUB_STEP_SUMMARY: "" },
  });
  assert.notEqual(lauf.status, 0, "erwartet: fehlt der Kopf, endet der Lauf mit einem Fehlercode");
  assert.match(`${lauf.stdout}${lauf.stderr}`, /Kopf/, "erwartet: die Ausgabe nennt den fehlenden Kopf");
});

const TESTDATEI = "test/anrufe/a.test.js";
const FREMDER_TEST_COMMIT = "4".repeat(40);

function fremderCommit(sha) {
  return { sha, autorName: "jonas", autorMail: FREMDE_MAIL, committerMail: FREMDE_MAIL };
}

function nurTestQuellen({ dateien = [TESTDATEI], commit = fremderCommit(FREMDER_TEST_COMMIT), pushes = [push(FREMDER_TEST_COMMIT, BOT, 1)], pr = pull() } = {}) {
  return quellen({ commits: [commit], dateien: { [FREMDER_TEST_COMMIT]: dateien }, pushes, pr, enthaelt: (sha, after) => sha === after });
}

test("SG-21 fremder Autor ändert eine Datei unter test/ → rot mit kurzem SHA und Pfad", async () => {
  const gefunden = await befunde(nurTestQuellen());
  assert.equal(gefunden.length, 1, "erwartet: ein fremder Commit unter test/ ist ein Befund, Tests kommen nur vom Bausystem");
  assert.ok(gefunden[0].includes(kurz(FREMDER_TEST_COMMIT)), `erwartet: der Befund nennt den kurzen SHA: ${gefunden[0]}`);
  assert.ok(gefunden[0].includes(TESTDATEI), `erwartet: der Befund nennt die betroffene Testdatei: ${gefunden[0]}`);
  assert.match(gefunden[0], /Bausystem/);
});

test("SG-21 Commit unter test/ mit Bot-Mail, aber von einem anderen Konto gepusht → rot und nennt Pusher und Pfad", async () => {
  const gefunden = await befunde(nurTestQuellen({ commit: botCommit(FREMDER_TEST_COMMIT), pushes: [push(FREMDER_TEST_COMMIT, FREMDER, 1)] }));
  assert.equal(gefunden.length, 1, "erwartet: auch für Tests muss der früheste Push vom Bot kommen");
  assert.ok(gefunden[0].includes(FREMDER), `erwartet: der Befund nennt das Konto, das gepusht hat: ${gefunden[0]}`);
  assert.ok(gefunden[0].includes(TESTDATEI), `erwartet: der Befund nennt die Testdatei: ${gefunden[0]}`);
});

test("SG-21 Commit unter test/ ohne gefundenen Push → rot", async () => {
  const gefunden = await befunde(nurTestQuellen({ commit: botCommit(FREMDER_TEST_COMMIT), pushes: [] }));
  assert.equal(gefunden.length, 1, "erwartet: ohne Push für einen Commit unter test/ ist der Check fail-closed rot");
  assert.ok(gefunden[0].includes(kurz(FREMDER_TEST_COMMIT)), gefunden[0]);
});

test("SG-21 Commit mit Bot-Mail, aber anderem Autor-Namen ändert src/ oder test/ → rot", async (t) => {
  for (const pfad of ["src/config.ts", TESTDATEI]) {
    await t.test(pfad, async () => {
      const commit = { ...botCommit(FREMDER_TEST_COMMIT), autorName: "jonas" };
      const gefunden = await befunde(nurTestQuellen({ commit, dateien: [pfad] }));
      assert.equal(gefunden.length, 1, `erwartet: der Autor-Name muss ${BOT} sein, die Mail allein reicht nicht (${pfad})`);
      assert.ok(gefunden[0].includes(pfad), `erwartet: der Befund nennt ${pfad}: ${gefunden[0]}`);
    });
  }
});

test("SG-21 Bot-Commit unter test/, vom Bot gepusht, PR vom Bot geöffnet → grün", async () => {
  assert.deepEqual(await befunde(nurTestQuellen({ commit: botCommit(FREMDER_TEST_COMMIT) })), [], "erwartet: Tests des Bausystems sind ohne Befund");
});

test("SG-21 PR mit Änderung unter test/, nicht vom Bausystem geöffnet → rot und nennt PR, Öffner und Datei", async () => {
  const gefunden = await befunde(nurTestQuellen({ commit: botCommit(FREMDER_TEST_COMMIT), pr: pull({ oeffner: FREMDER }) }));
  const befund = gefunden.find((zeile) => zeile.includes(FREMDER));
  assert.ok(befund, `erwartet: ein PR mit Teständerung, den nicht das Bausystem geöffnet hat, ist rot und nennt den Öffner: ${gefunden.join(" | ")}`);
  assert.ok(befund.includes(String(PR)), `erwartet: der Befund nennt die PR-Nummer: ${befund}`);
  assert.ok(befund.includes(TESTDATEI), `erwartet: der Befund nennt eine betroffene Datei: ${befund}`);
});

test("SG-21 PR aus einem Fork mit Änderung unter apps/web/test/ → rot und nennt Fork und Datei", async () => {
  const webTest = "apps/web/test/x.test.js";
  const gefunden = await befunde(nurTestQuellen({ commit: botCommit(FREMDER_TEST_COMMIT), dateien: [webTest], pr: pull({ kopfRepo: "fremd/hermes" }) }));
  const befund = gefunden.find((zeile) => /Fork/.test(zeile));
  assert.ok(befund, `erwartet: ein Fork-PR mit Teständerung ist rot mit Grund Fork: ${gefunden.join(" | ")}`);
  assert.ok(befund.includes(webTest), `erwartet: der Befund nennt eine betroffene Datei: ${befund}`);
});

test("SG-21 Herkunftspfade: jeder Pfad, den der Testschutz schützt, wird geprüft, andere nicht", async (t) => {
  const faelle = [
    ["test/a/b.test.js", true],
    ["test/helpers/x.mjs", true],
    ["apps/web/test/x.test.js", true],
    ["test/testbaenke-run.mjs", true],
    ["apps/web/tests/a.test.js", false],
    ["x/apps/web/test/a.test.js", false],
    ["docs/x.md", false],
  ];
  for (const [pfad, geprueft] of faelle) {
    await t.test(pfad, async () => {
      const gefunden = await befunde(nurTestQuellen({ dateien: [pfad] }));
      assert.equal(gefunden.length > 0, geprueft, `erwartet: ein fremder Commit auf ${pfad} ist ${geprueft ? "ein" : "kein"} Befund: ${gefunden.join(" | ")}`);
    });
  }
});

async function befundeImGitStand(stand, { basis, pushes }) {
  const { echteQuellen, srcHerkunftBefunde } = await werkzeug();
  const echt = echteQuellen();
  const vorher = process.cwd();
  process.chdir(stand.ordner);
  try {
    const kopf = stand.git("rev-parse", "HEAD");
    const lokaleQuellen = { ...echt, pull: async () => pull(), pushes: async () => pushes(kopf) };
    return { kopf, gefunden: await srcHerkunftBefunde({ repo: REPO, pr: PR, basis, kopf, quellen: lokaleQuellen }) };
  } finally {
    process.chdir(vorher);
  }
}

function commitAls(stand, { name, mail }, { pfad, inhalt, titel }) {
  writeFileSync(join(stand.ordner, pfad), inhalt);
  stand.git("add", "-A");
  stand.git("-c", `user.name=${name}`, "-c", `user.email=${mail}`, "commit", "-q", "-m", titel);
  return stand.git("rev-parse", "HEAD");
}

test("SG-21 Commit mit dem Titel des Test-Commits, aber fremdem Autor, ändert eine bestehende Testdatei → rot in src-Herkunft", async () => {
  const stand = gitStand();
  try {
    const basis = stand.commit({ [TESTDATEI]: "erwartung alt\n" }, { titel: "basis" });
    stand.commit({ [TESTDATEI]: "erwartung schwach\n" }, { titel: TEST_COMMIT_TITEL, autor: FREMDER_AUTOR });
    const { kopf, gefunden } = await befundeImGitStand(stand, { basis, pushes: (sha) => [push(sha, BOT, 1)] });
    assert.ok(gefunden.length >= 1, "erwartet: der Titel des Test-Commits gibt einem fremden Autor keine Herkunft vom Bausystem");
    assert.ok(gefunden.some((zeile) => zeile.includes(kurz(kopf)) && zeile.includes(TESTDATEI)), `erwartet: der Befund nennt SHA und Testdatei: ${gefunden.join(" | ")}`);
  } finally {
    stand.aufraeumen();
  }
});

test("SG-21 echter Bot-Commit (Name, Autor- und Committer-Mail) auf eine Testdatei → grün in src-Herkunft", async () => {
  const stand = gitStand();
  try {
    const basis = stand.commit({ [TESTDATEI]: "erwartung alt\n" }, { titel: "basis" });
    commitAls(stand, { name: BOT, mail: BOT_MAIL }, { pfad: TESTDATEI, inhalt: "erwartung neu\n", titel: TEST_COMMIT_TITEL });
    const { gefunden } = await befundeImGitStand(stand, { basis, pushes: (sha) => [push(sha, BOT, 1)] });
    assert.deepEqual(gefunden, [], "erwartet: ein Commit, den das Bausystem geschrieben und gepusht hat, ist ohne Befund");
  } finally {
    stand.aufraeumen();
  }
});

test("SG-21 Commit mit Bot-Mail, aber anderem Autor-Namen im echten Git-Stand → rot", async () => {
  const stand = gitStand();
  try {
    const basis = stand.commit({ [TESTDATEI]: "erwartung alt\n" }, { titel: "basis" });
    commitAls(stand, { name: "jonas", mail: BOT_MAIL }, { pfad: TESTDATEI, inhalt: "erwartung neu\n", titel: TEST_COMMIT_TITEL });
    const { gefunden } = await befundeImGitStand(stand, { basis, pushes: (sha) => [push(sha, BOT, 1)] });
    assert.equal(gefunden.length, 1, `erwartet: die Prüfung liest den Autor-Namen aus git und verlangt ${BOT}: ${gefunden.join(" | ")}`);
  } finally {
    stand.aufraeumen();
  }
});

test("SG-21 Merge-Commit eines fremden Kontos mit dem Titel des Test-Commits bringt Test-Änderungen eines anderen Zweigs mit → rot, nennt den Pusher", async () => {
  const stand = gitStand();
  try {
    const basis = stand.commit({ [TESTDATEI]: "erwartung alt\n" }, { titel: "basis" });
    stand.wechsle(basis, "anderer");
    const mitgebracht = commitAls(stand, { name: BOT, mail: BOT_MAIL }, { pfad: TESTDATEI, inhalt: "erwartung anderer zweig\n", titel: "Tests für #99 Häppchen 1 (rot)" });
    stand.wechsle(basis, "paket/7900-h1");
    stand.git("merge", "-q", "--no-ff", "-m", TEST_COMMIT_TITEL, "anderer");
    const { gefunden } = await befundeImGitStand(stand, { basis, pushes: (sha) => [push(sha, FREMDER, 1)] });
    const befund = gefunden.find((zeile) => zeile.includes(kurz(mitgebracht)));
    assert.ok(befund, `erwartet: der mitgebrachte Test-Commit ist vom fremden Konto gepusht und ein Befund: ${gefunden.join(" | ")}`);
    assert.ok(befund.includes(FREMDER), `erwartet: der Befund nennt das Konto, das gepusht hat: ${befund}`);
    assert.ok(befund.includes(TESTDATEI), `erwartet: der Befund nennt die Testdatei: ${befund}`);
  } finally {
    stand.aufraeumen();
  }
});
