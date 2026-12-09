import assert from "node:assert/strict";
import { test } from "node:test";

import { echteQuellen, laufBefunde } from "../../tools/freigabe.mjs";

const KOPF = "a".repeat(40);
const JETZT = Date.parse("2026-11-09T12:00:00Z");
const BRANCH = "dependabot/github_actions/klein";
const LOCK = "package-lock.json";
const WORKFLOW = ".github/workflows/ci.yml";
const SETUP = ".github/actions/setup/action.yml";
const ALTE_FASSUNG = "1".repeat(40);
const NEUE_FASSUNG = "2".repeat(40);
const ZWEITE_NEUE_FASSUNG = "3".repeat(40);
const AKTION = { [WORKFLOW]: [`      - uses: actions/checkout@${ALTE_FASSUNG}\n`, `      - uses: actions/checkout@${NEUE_FASSUNG}\n`] };
const NPM = { [LOCK]: [lockfile("8.1.0"), lockfile("8.1.1")] };
const PAKET = { oekosystem: "actions", name: "actions/checkout", alt: ALTE_FASSUNG, neu: NEUE_FASSUNG };
const NULL_SHA = "0".repeat(40);
const ZWEIG_WEG = 404;
const NICHT_VERARBEITBAR = 422;
const SERVERFEHLER = 500;
const SHA = { alt: "b".repeat(40), erster: "c".repeat(40), rebase: "d".repeat(40), letzter: "e".repeat(40), geloescht: "f".repeat(40) };

function vorTagen(tage) {
  return new Date(JETZT - tage * 86_400_000).toISOString();
}

function lockfile(version) {
  return JSON.stringify({ lockfileVersion: 3, packages: { "": { name: "hermes", version: "1.0.0" }, "node_modules/ws": { version } } });
}

function pullVon(ref = BRANCH) {
  return { number: 42, head: { sha: KOPF, ref }, base: { ref: "master" }, title: "Update", user: { login: "dependabot[bot]" }, labels: [] };
}

function approve() {
  const urteil = ["PASS, kein MUSS-Befund.", "", "## Migrationsprüfung", "### actions/checkout", "Quelle: https://example.test/notes", "Auszug: Entfernt die alte API.", "Nutzung: git grep alteApi: kein Treffer", ""];
  return { user: { login: "Antonio20045" }, state: "APPROVED", commit_id: KOPF, body: urteil.join("\n") };
}

function quellenMit(ueberschreibt) {
  return {
    veroeffentlicht: async () => vorTagen(400),
    ersterPush: async () => vorTagen(400),
    ersterFix: async () => false,
    nodeLtsSeit: async () => vorTagen(400).slice(0, 10),
    queueEintraege: async () => [],
    liegtVor: async () => false,
    pull: async () => ({ head: { ref: "paket/fach" }, labels: [] }),
    offenePRs: async () => [],
    dateienVon: async () => [],
    notAus: async () => [],
    ...ueberschreibt,
  };
}

function lauf(stand, ueberschreibt, imQueue = true) {
  const dateien = Object.keys(stand).map((pfad) => ({ status: "M", pfad }));
  const lesen = (ref, pfad) => stand[pfad]?.[ref === "basis" ? 0 : 1];
  return laufBefunde({ pull: pullVon(), reviews: [approve()], dateien, imQueue, basis: "basis", kopf: "kopf", lesen, jetzt: JETZT, quellen: quellenMit(ueberschreibt) });
}

function antwort(status, koerper, weiter) {
  const kopfzeilen = { "content-type": "application/json", ...(weiter ? { link: `<${weiter}>; rel="next"` } : {}) };
  return new Response(JSON.stringify(koerper), { status, headers: kopfzeilen });
}

function alsInhalt(text) {
  const base64 = Buffer.from(text).toString("base64");
  return { encoding: "base64", content: base64.replace(/(.{60})/g, "$1\n") };
}

function workflowMit(...fassungen) {
  return fassungen.map((fassung) => `      - uses: actions/checkout@${fassung}\n`).join("");
}

function push(after, tage, art = "push") {
  return { ref: `refs/heads/${BRANCH}`, after, timestamp: vorTagen(tage), activity_type: art };
}

function seitenAdresse(nummer) {
  return `https://api.github.com/repos/o/r/activity?ref=${encodeURIComponent(BRANCH)}&per_page=100&page=${nummer}`;
}

function githubAntwort(adresse, { seiten, inhalte, activityStatus }) {
  const url = new URL(adresse);
  const pfad = decodeURIComponent(url.pathname);
  if (pfad === "/repos/o/r/activity") {
    if (activityStatus) return antwort(activityStatus, { message: "kaputt" });
    const nummer = Number(url.searchParams.get("page") ?? 1);
    return antwort(200, seiten[nummer - 1] ?? [], nummer < seiten.length ? seitenAdresse(nummer + 1) : undefined);
  }
  const datei = pfad.replace("/repos/o/r/contents/", "");
  const stand = url.searchParams.get("ref");
  const eintrag = inhalte[stand]?.[datei];
  if (typeof eintrag === "number") return antwort(eintrag, { message: "nicht da" });
  if (eintrag === undefined) return antwort(ZWEIG_WEG, { message: "Not Found" });
  return antwort(200, alsInhalt(eintrag));
}

async function ersterPushAus({ seiten = [[]], inhalte = {}, activityStatus, paket = PAKET, pfade = [WORKFLOW] }) {
  const vorher = globalThis.fetch;
  const repoVorher = process.env.GITHUB_REPOSITORY;
  const gefragt = [];
  process.env.GITHUB_REPOSITORY = "o/r";
  globalThis.fetch = async (adresse) => {
    gefragt.push(new URL(String(adresse)));
    return githubAntwort(String(adresse), { seiten, inhalte, activityStatus });
  };
  try {
    const { ersterPush } = echteQuellen(pullVon(), "9".repeat(40));
    assert.equal(typeof ersterPush, "function", "erwartet: echteQuellen liefert die Quelle ersterPush(paket, pfade)");
    const zeit = await ersterPush(paket, pfade);
    return { zeit, gefragt };
  } finally {
    globalThis.fetch = vorher;
    if (repoVorher === undefined) delete process.env.GITHUB_REPOSITORY;
    else process.env.GITHUB_REPOSITORY = repoVorher;
  }
}

test("ein altes Action-Release, dessen erster Push dieser Fassung drei Tage alt ist, wartet noch", async () => {
  const befunde = await lauf(AKTION, { ersterPush: async () => vorTagen(3) });
  assert.deepEqual(befunde, [`Update-PR: actions/checkout ${NEUE_FASSUNG} ist jünger als 14 Tage (jüngstes Datum: erster Push dieser Fassung vom 2026-11-06).`], "erwartet: der erste Push dieser Fassung ist das jüngste Datum");
});

test("eine zurückgedatierte Action mit 400 Tage alter Veröffentlichung ist auch im PR-Lauf rot, wenn ihr erster Push drei Tage alt ist", async () => {
  const befunde = await lauf(AKTION, { veroeffentlicht: async () => vorTagen(400), ersterPush: async () => vorTagen(3) }, false);
  assert.deepEqual(befunde, [`Update-PR: actions/checkout ${NEUE_FASSUNG} ist jünger als 14 Tage (jüngstes Datum: erster Push dieser Fassung vom 2026-11-06).`], "erwartet: der PR-Lauf meldet die zu junge Action");
});

test("ist die Veröffentlichung jünger als der erste Push, nennt die Meldung die Veröffentlichung", async () => {
  const befunde = await lauf(AKTION, { veroeffentlicht: async () => vorTagen(2), ersterPush: async () => vorTagen(5) });
  assert.deepEqual(befunde, [`Update-PR: actions/checkout ${NEUE_FASSUNG} ist jünger als 14 Tage (jüngstes Datum: Veröffentlichung vom 2026-11-07).`]);
});

test("der erste Push wird für das Action-Paket und die geänderten Dateien unter .github/workflows und .github/actions gefragt", async () => {
  const stand = { ...AKTION, [SETUP]: ["runs:\n  using: composite\n", "runs:\n  using: composite\n  steps: []\n"], "docs/x.md": ["a", "b"] };
  const gefragt = [];
  const ersterPush = async (paket, pfade) => {
    gefragt.push({ name: paket.name, neu: paket.neu, pfade: pfade.toSorted() });
    return vorTagen(400);
  };
  assert.deepEqual(await lauf(stand, { ersterPush }), []);
  assert.deepEqual(gefragt, [{ name: "actions/checkout", neu: NEUE_FASSUNG, pfade: [SETUP, WORKFLOW] }], "erwartet: ersterPush(paket, pfade) mit den geänderten Workflow- und Action-Dateien");
});

test("ohne ersten Push dieser Fassung ist das Alter der Action nicht bestimmbar", async () => {
  const befunde = await lauf(AKTION, { ersterPush: async () => undefined });
  assert.deepEqual(befunde, [`Update-PR: Alter von actions/checkout ${NEUE_FASSUNG} nicht bestimmbar.`]);
});

test("ein Fehler bei der Push-Abfrage wirft und merged nicht", async () => {
  await assert.rejects(lauf(AKTION, { ersterPush: async () => { throw new Error("GitHub: HTTP 500"); } }), /HTTP 500/);
});

test("ein erster Push vor mehr als vierzehn Tagen ergibt bei altem Stand keinen Befund", async () => {
  assert.deepEqual(await lauf(AKTION, { ersterPush: async () => vorTagen(15) }), []);
  assert.match((await lauf(AKTION, { ersterPush: async () => vorTagen(13) }))[0], /14 Tage \(jüngstes Datum: erster Push dieser Fassung vom/);
});

test("ein junger Stand der Action wartet trotz altem Push-Zeitpunkt", async () => {
  const befunde = await lauf(AKTION, { veroeffentlicht: async () => vorTagen(2), ersterPush: async () => vorTagen(400) });
  assert.match(befunde[0], /jünger als 14 Tage/);
});

test("npm-Pakete fragen den Push-Zeitpunkt nicht ab", async () => {
  const ersterPush = async () => { throw new Error("darf nicht gefragt werden"); };
  assert.deepEqual(await lauf(NPM, { ersterPush, veroeffentlicht: async () => vorTagen(400) }), []);
  assert.deepEqual(await lauf(NPM, { ersterPush, veroeffentlicht: async () => vorTagen(400) }, false), []);
});

test("der erste Push ist der früheste Zeitstempel der Activity, in dessen Stand die neue Fassung steht", async () => {
  const seiten = [[push(SHA.letzter, 2, "force_push"), push(SHA.erster, 15, "branch_creation"), push(SHA.alt, 20)]];
  const inhalte = { [SHA.letzter]: { [WORKFLOW]: workflowMit(NEUE_FASSUNG) }, [SHA.erster]: { [WORKFLOW]: workflowMit(NEUE_FASSUNG) }, [SHA.alt]: { [WORKFLOW]: workflowMit(ALTE_FASSUNG) } };
  const { zeit, gefragt } = await ersterPushAus({ seiten, inhalte });
  assert.equal(zeit, vorTagen(15), "erwartet: der Zeitstempel des ersten Pushs mit der neuen Fassung");
  const activity = gefragt.filter(({ pathname }) => pathname === "/repos/o/r/activity");
  assert.ok(activity.length > 0);
  assert.ok(activity.every(({ searchParams }) => searchParams.get("ref") === BRANCH));
  const inhaltsRefs = gefragt.filter(({ pathname }) => pathname.includes("/contents/")).map(({ searchParams }) => searchParams.get("ref"));
  assert.ok(inhaltsRefs.includes(SHA.erster), "erwartet: der Inhalt wird am gepushten Commit gelesen");
});

test("ein Rebase setzt die Frist nicht zurück, der frühere Push derselben Fassung zählt", async () => {
  const seiten = [[push(SHA.letzter, 2, "force_push"), push(SHA.rebase, 8, "force_push"), push(SHA.erster, 15)]];
  const mitFassung = { [WORKFLOW]: workflowMit(NEUE_FASSUNG) };
  const { zeit } = await ersterPushAus({ seiten, inhalte: { [SHA.letzter]: mitFassung, [SHA.rebase]: mitFassung, [SHA.erster]: mitFassung } });
  assert.equal(zeit, vorTagen(15), "erwartet: der früheste Push, nicht der letzte Rebase");
});

test("die Activity wird über alle Seiten gelesen", async () => {
  const seiten = [[push(SHA.letzter, 2, "force_push")], [push(SHA.erster, 15)]];
  const mitFassung = { [WORKFLOW]: workflowMit(NEUE_FASSUNG) };
  const { zeit, gefragt } = await ersterPushAus({ seiten, inhalte: { [SHA.letzter]: mitFassung, [SHA.erster]: mitFassung } });
  assert.equal(zeit, vorTagen(15), "erwartet: der früheste Push von der zweiten Seite");
  assert.ok(gefragt.some(({ searchParams }) => searchParams.get("page") === "2"));
});

test("ein gelöschter Zweig gleichen Namens zählt nicht, der echte erste Push zählt", async () => {
  const seiten = [[push(SHA.erster, 10, "branch_creation"), push(NULL_SHA, 30, "branch_deletion"), push(SHA.geloescht, 40)]];
  const inhalte = { [SHA.erster]: { [WORKFLOW]: workflowMit(NEUE_FASSUNG) }, [SHA.geloescht]: { [WORKFLOW]: ZWEIG_WEG }, [NULL_SHA]: { [WORKFLOW]: NICHT_VERARBEITBAR } };
  const { zeit } = await ersterPushAus({ seiten, inhalte });
  assert.equal(zeit, vorTagen(10), "erwartet: 404 und 422 der Inhalts-Abfrage zählen als steht nicht drin");
});

test("mehrere neue Fassungen zählen erst ab dem Push, in dem jede davon steht", async () => {
  const paket = { ...PAKET, neu: `${NEUE_FASSUNG} ${ZWEITE_NEUE_FASSUNG}` };
  const zweite = ".github/workflows/zwei.yml";
  const seiten = [[push(SHA.letzter, 4), push(SHA.erster, 15)]];
  const inhalte = {
    [SHA.letzter]: { [WORKFLOW]: workflowMit(NEUE_FASSUNG), [zweite]: workflowMit(ZWEITE_NEUE_FASSUNG) },
    [SHA.erster]: { [WORKFLOW]: workflowMit(NEUE_FASSUNG), [zweite]: workflowMit(ALTE_FASSUNG) },
  };
  const { zeit } = await ersterPushAus({ seiten, inhalte, paket, pfade: [WORKFLOW, zweite] });
  assert.equal(zeit, vorTagen(4), "erwartet: erst der Push mit beiden Fassungen zählt");
});

test("ohne Eintrag, in dem die Fassung steht, gibt es keinen ersten Push", async () => {
  const { zeit } = await ersterPushAus({ seiten: [[push(SHA.alt, 20)]], inhalte: { [SHA.alt]: { [WORKFLOW]: workflowMit(ALTE_FASSUNG) } } });
  assert.equal(zeit, undefined);
  assert.equal((await ersterPushAus({ seiten: [[]] })).zeit, undefined);
});

test("ein HTTP-Fehler der Activity-Abfrage wirft", async () => {
  await assert.rejects(ersterPushAus({ activityStatus: SERVERFEHLER }), /HTTP 500/);
});

test("ein anderer HTTP-Fehler der Inhalts-Abfrage als 404 oder 422 wirft", async () => {
  const seiten = [[push(SHA.letzter, 2), push(SHA.erster, 15)]];
  const inhalte = { [SHA.letzter]: { [WORKFLOW]: workflowMit(NEUE_FASSUNG) }, [SHA.erster]: { [WORKFLOW]: SERVERFEHLER } };
  await assert.rejects(ersterPushAus({ seiten, inhalte }), /HTTP 500/);
});
