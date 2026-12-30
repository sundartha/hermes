import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

import { GITHUB_TOKEN_DER_UMGEBUNG, LANGE_TOKEN } from "../gemeinsam/erfundene-geheimnisse.js";
import { skriptLauf } from "../gemeinsam/skript-lauf.js";
import { sparseErlaubt } from "../helpers/workflow-aufruf.js";
import { EREIGNISSE, laeuft } from "../helpers/workflow-ausdruck.js";

const SKRIPT_URL = new URL("../../scripts/ci/ueberholt.mjs", import.meta.url);
const SKRIPT = fileURLToPath(SKRIPT_URL);
const CI_TEXT = readFileSync(new URL("../../.github/workflows/ci.yml", import.meta.url), "utf8");
const WORKFLOW = parse(CI_TEXT);
const HERMES_EINGABEN = {};
const CODEOWNERS = readFileSync(new URL("../../.github/CODEOWNERS", import.meta.url), "utf8");
const GITHUB_API = "https://api.github.com";
const FREMDE_BASIS = "https://boese.example";
const TOKEN = LANGE_TOKEN.githubPat;
const REPO = "sundartha/hermes";
const SEITENGROESSE = 100;
const API_HOECHSTENS_LAEUFE = 1000;
const ZEITGRENZE_MS = 120_000;
const CI_PFAD = ".github/workflows/ci.yml";

const EIGENE_ID = 500;
const EIGENER_PR = 7331;
const ANDERER_PR = 7170;
const zweig = (pr, sha) => `gh-readonly-queue/master/pr-${pr}-${sha.repeat(40 / sha.length)}`;
const EIGENER_ZWEIG = zweig(EIGENER_PR, "dc95");
const ALTER_ZWEIG = zweig(EIGENER_PR, "157c");
const FREMDER_ZWEIG = zweig(ANDERER_PR, "bc8a");

async function laden() {
  const modul = await import("../../scripts/ci/ueberholt.mjs").catch(() => undefined);
  assert.ok(modul, "scripts/ci/ueberholt.mjs fehlt: das Skript bricht überholte Warteschlangen-Läufe ab");
  return modul;
}

function lauf(id, felder = {}) {
  return {
    id,
    name: "CI",
    path: CI_PFAD,
    workflow_id: 1,
    event: "merge_group",
    status: "in_progress",
    conclusion: null,
    head_branch: FREMDER_ZWEIG,
    created_at: "2026-12-06T18:00:00Z",
    run_started_at: "2026-12-06T18:00:00Z",
    updated_at: "2026-12-06T18:10:00Z",
    ...felder,
  };
}

const eigenerLauf = () => lauf(EIGENE_ID, { head_branch: EIGENER_ZWEIG });

const json = (status, koerper) =>
  new Response(JSON.stringify(koerper), { status, headers: { "content-type": "application/json" } });

function welt(einstellungen = {}) {
  return {
    laeufe: [eigenerLauf()],
    zweige: new Set([EIGENER_ZWEIG]),
    zweigAntwort: {},
    pulls: {},
    pullAntwort: {},
    ciJob: {},
    jobsAntwort: {},
    cancelAntwort: {},
    ...einstellungen,
  };
}

function seite(eintraege, suche) {
  const groesse = Math.min(Number(suche.get("per_page") ?? 30), SEITENGROESSE);
  const nummer = Number(suche.get("page") ?? 1);
  return eintraege.slice((nummer - 1) * groesse, nummer * groesse);
}

function erzeugtIm(lauf, bereich) {
  if (!bereich) return true;
  const zeit = Date.parse(lauf.created_at);
  const [von, bis] = bereich.replace(/^>=/, "").split("..");
  if (von && von !== "*" && zeit < Date.parse(von)) return false;
  return !(bis && bis !== "*" && zeit > Date.parse(bis));
}

function passtZurSuche(lauf, nurCi, suche) {
  const ereignis = suche.get("event");
  const stand = suche.get("status");
  const zweigName = suche.get("branch");
  if (nurCi && lauf.path !== CI_PFAD) return false;
  if (ereignis && lauf.event !== ereignis) return false;
  if (stand && lauf.status !== stand && lauf.conclusion !== stand) return false;
  if (zweigName && lauf.head_branch !== zweigName) return false;
  return erzeugtIm(lauf, suche.get("created"));
}

function laufListe(laeufe, nurCi, suche) {
  const gefiltert = laeufe.filter((l) => passtZurSuche(l, nurCi, suche));
  gefiltert.sort((a, b) => b.id - a.id);
  const sichtbar = gefiltert.slice(0, API_HOECHSTENS_LAEUFE);
  return { total_count: gefiltert.length, workflow_runs: seite(sichtbar, suche) };
}

function zweigAbfrage(w, name) {
  if (w.zweigAntwort[name]) return w.zweigAntwort[name]();
  return w.zweige.has(name) ? json(200, { name }) : json(404, { message: "Branch not found" });
}

function pullAbfrage(w, nummer) {
  if (w.pullAntwort[nummer]) return w.pullAntwort[nummer]();
  return json(200, { number: nummer, state: "open", merged: w.pulls[nummer] ?? false });
}

function jobsAbfrage(w, id, suche) {
  if (w.jobsAntwort[id]) return w.jobsAntwort[id]();
  const ci = w.ciJob[id] ?? { status: "in_progress", conclusion: null };
  const jobs = [
    { id: id * 10, name: "Prüfungen", status: "completed", conclusion: "success" },
    { id: id * 10 + 1, name: "CI", ...ci },
  ];
  return json(200, { total_count: jobs.length, jobs: seite(jobs, suche) });
}

function cancelAbfrage(w, id) {
  if (w.cancelAntwort[id]) return w.cancelAntwort[id]();
  return json(202, {});
}

function antworte(w, { methode, pfad, suche }) {
  const rest = pfad.replace(`/repos/${REPO}`, "");
  if (methode === "POST") {
    const abbruch = rest.match(/^\/actions\/runs\/(\d+)\/cancel$/);
    return abbruch ? cancelAbfrage(w, Number(abbruch[1])) : undefined;
  }
  if (/^\/actions\/workflows\/(ci\.yml|1)\/runs$/.test(rest)) return json(200, laufListe(w.laeufe, true, suche));
  if (rest === "/actions/runs") return json(200, laufListe(w.laeufe, false, suche));
  const zweigTreffer = rest.match(/^\/branches\/(.+)$/);
  if (zweigTreffer) return zweigAbfrage(w, decodeURIComponent(zweigTreffer[1]));
  const pull = rest.match(/^\/pulls\/(\d+)$/);
  if (pull) return pullAbfrage(w, Number(pull[1]));
  const jobs = rest.match(/^\/actions\/runs\/(\d+)\/jobs$/);
  if (jobs) return jobsAbfrage(w, Number(jobs[1]), suche);
  const einzeln = rest.match(/^\/actions\/runs\/(\d+)$/);
  const gefunden = einzeln && w.laeufe.find((l) => l.id === Number(einzeln[1]));
  return gefunden ? json(200, gefunden) : undefined;
}

function aufzeichnendesFetch(w) {
  const anfragen = [];
  const fetch = async (ziel, init = {}) => {
    const adresse = new URL(String(ziel));
    const methode = (init.method ?? "GET").toUpperCase();
    anfragen.push({ methode, adresse: String(ziel), pfad: adresse.pathname, suche: adresse.searchParams, anmeldung: new Headers(init.headers).get("authorization") });
    const antwort = antworte(w, { methode, pfad: adresse.pathname, suche: adresse.searchParams });
    if (antwort === undefined) return json(418, { message: `Attrappe kennt ${methode} ${adresse.pathname} nicht` });
    return antwort;
  };
  return { fetch, anfragen };
}

const abbrechenEnv = (felder = {}) => ({
  GITHUB_REPOSITORY: REPO,
  GITHUB_REF: `refs/heads/${EIGENER_ZWEIG}`,
  GITHUB_HEAD_REF: "",
  GITHUB_EVENT_NAME: "merge_group",
  GITHUB_RUN_ID: String(EIGENE_ID),
  GITHUB_API_URL: FREMDE_BASIS,
  GH_TOKEN: TOKEN,
  ...felder,
});

async function abbrechenMit(w, env = abbrechenEnv()) {
  const { abbrechen } = await laden();
  assert.equal(typeof abbrechen, "function", "scripts/ci/ueberholt.mjs exportiert abbrechen({ env, fetch, schreibe })");
  const { fetch, anfragen } = aufzeichnendesFetch(w);
  const zeilen = [];
  const schreibe = (zeile) => void zeilen.push(String(zeile));
  let wurf;
  await abbrechen({ env, fetch, schreibe }).catch((fehler) => void (wurf = fehler));
  const abbrueche = anfragen.filter((a) => a.methode === "POST");
  const abgebrochen = abbrueche.map((a) => Number(a.pfad.match(/\/actions\/runs\/(\d+)\/cancel$/)?.[1]));
  abgebrochen.sort((a, b) => a - b);
  return { anfragen, abgebrochen, ausgabe: zeilen.join("\n"), wurf };
}

const wirft = () => {
  throw new TypeError("fetch failed");
};
const fristAbgelaufen = () => {
  throw new DOMException("Frist abgelaufen", "TimeoutError");
};
const status = (code) => () => json(code, { message: `Status ${code}` });

const FREMDER_KANDIDAT = { laeufe: [eigenerLauf(), lauf(410)] };

const TABELLE = [
  [
    "Kriterium 1: der ältere Lauf desselben PRs wird abgebrochen, auch wenn sein Zweig noch existiert",
    welt({ laeufe: [eigenerLauf(), lauf(400, { head_branch: ALTER_ZWEIG })], zweige: new Set([EIGENER_ZWEIG, ALTER_ZWEIG]) }),
    [400],
  ],
  [
    "Kriterium 1: ein wartender (queued) älterer Lauf desselben PRs wird abgebrochen",
    welt({ laeufe: [eigenerLauf(), lauf(401, { head_branch: ALTER_ZWEIG, status: "queued" })] }),
    [401],
  ],
  [
    "Kriterium 2: Vordermann von Hand entfernt (Zweig fehlt, PR offen, Job CI läuft) wird abgebrochen",
    welt(FREMDER_KANDIDAT),
    [410],
  ],
  [
    "Kriterium 2: Vordermann entfernt, Job CI rot beendet, Nebenjob läuft noch: wird abgebrochen",
    welt({ ...FREMDER_KANDIDAT, ciJob: { 410: { status: "completed", conclusion: "failure" } } }),
    [410],
  ],
  [
    "Kriterium 3: Vordermann grün, sein Zweig existiert: läuft weiter",
    welt({ ...FREMDER_KANDIDAT, zweige: new Set([EIGENER_ZWEIG, FREMDER_ZWEIG]) }),
    [],
  ],
  [
    "Kriterium 3: Vordermann gemergt, Nebenjob läuft noch (merged: true): läuft weiter",
    welt({ ...FREMDER_KANDIDAT, pulls: { [ANDERER_PR]: true } }),
    [],
  ],
  [
    "Kriterium 3: Job CI des Kandidaten grün, Zweig fehlt, PR offen: läuft weiter",
    welt({ ...FREMDER_KANDIDAT, ciJob: { 410: { status: "completed", conclusion: "success" } } }),
    [],
  ],
  [
    "Kriterium 4: ein Lauf desselben PRs mit größerer Lauf-ID wird nie abgebrochen",
    welt({ laeufe: [eigenerLauf(), lauf(600, { head_branch: ALTER_ZWEIG })] }),
    [],
  ],
  ...["waiting", "pending", "requested", "completed"].map((stand) => [
    `Kriterium 4: ein älterer Lauf desselben PRs im Status ${stand} wird nicht abgebrochen`,
    welt({
      laeufe: [eigenerLauf(), lauf(402, { head_branch: ALTER_ZWEIG, status: stand, conclusion: stand === "completed" ? "failure" : null })],
    }),
    [],
  ]),
  [
    "Kriterium 4: Läufe auf master, von push, von pull_request und auf anderem Zielzweig werden nie abgebrochen",
    welt({
      laeufe: [
        eigenerLauf(),
        lauf(300, { event: "push", head_branch: "master" }),
        lauf(301, { event: "pull_request", head_branch: `pr-${EIGENER_PR}-zweig` }),
        lauf(302, { head_branch: `gh-readonly-queue/release/pr-${EIGENER_PR}-${"a".repeat(40)}` }),
        lauf(303, { event: "pull_request", head_branch: "master" }),
      ],
    }),
    [],
  ],
  [
    "Nicht-Ziel: ein älterer Lauf von freigabe.yml desselben PRs wird nicht abgebrochen",
    welt({
      laeufe: [
        eigenerLauf(),
        lauf(403, { head_branch: ALTER_ZWEIG, name: "Freigabe-Prüfung", path: ".github/workflows/freigabe.yml", workflow_id: 2 }),
      ],
    }),
    [],
  ],
  [
    "Kriterium 5: liefert der eigene Zweig 404, ist der eigene Lauf überholt und bricht nichts ab",
    welt({ laeufe: [eigenerLauf(), lauf(400, { head_branch: ALTER_ZWEIG }), lauf(410)], zweige: new Set() }),
    [],
  ],
  [
    "Kriterium 5: Re-run eines überholten Laufs (kleinere ID, eigener Zweig fehlt) bricht den gültigen Lauf mit größerer ID nicht ab",
    welt({ laeufe: [lauf(EIGENE_ID, { head_branch: EIGENER_ZWEIG }), lauf(700, { head_branch: zweig(EIGENER_PR, "3ddd") })], zweige: new Set() }),
    [],
  ],
  ...[403, 500].map((code) => [
    `Kriterium 5: liefert der eigene Zweig ${code}, bricht der Lauf nichts ab`,
    welt({ laeufe: [eigenerLauf(), lauf(400, { head_branch: ALTER_ZWEIG }), lauf(410)], zweigAntwort: { [EIGENER_ZWEIG]: status(code) } }),
    [],
  ]),
  ...[
    ["403", status(403)],
    ["500", status(500)],
    ["Wurf", wirft],
    ["abgelaufene Frist", fristAbgelaufen],
  ].map(([fall, antwort]) => [
    `Kriterium 10: Zweig-Abfrage des Kandidaten mit ${fall} ist unbekannt, der Lauf läuft weiter`,
    welt({ ...FREMDER_KANDIDAT, zweigAntwort: { [FREMDER_ZWEIG]: antwort } }),
    [],
  ]),
  ...[
    ["404", status(404)],
    ["500", status(500)],
    ["Wurf", wirft],
    ["abgelaufene Frist", fristAbgelaufen],
  ].map(([fall, antwort]) => [
    `Kriterium 10: PR-Abfrage des Kandidaten mit ${fall} erfüllt Bedingung (b) nicht, der Lauf läuft weiter`,
    welt({ ...FREMDER_KANDIDAT, pullAntwort: { [ANDERER_PR]: antwort } }),
    [],
  ]),
  ...[
    ["500", status(500)],
    ["Wurf", wirft],
  ].map(([fall, antwort]) => [
    `Kriterium 2: Job-Abfrage des Kandidaten mit ${fall} lässt den Lauf weiterlaufen`,
    welt({ ...FREMDER_KANDIDAT, jobsAntwort: { 410: antwort } }),
    [],
  ]),
];

for (const [name, w, erwartet] of TABELLE) {
  test(`Überholte Läufe abbrechen: ${name}`, async () => {
    const { abgebrochen } = await abbrechenMit(w);
    assert.deepEqual(abgebrochen, erwartet, `cancel genau für ${JSON.stringify(erwartet)}`);
  });
}

test("Überholte Läufe abbrechen: Szenario Vordermann fällt heraus, der neue Lauf von C bricht nur den alten Lauf von C ab", async () => {
  const zweigC = zweig(EIGENER_PR, "dc95");
  const w = welt({
    laeufe: [
      lauf(100, { head_branch: zweig(9001, "aaaa"), status: "completed", conclusion: "failure" }),
      lauf(110, { head_branch: zweig(9002, "bbbb") }),
      lauf(120, { head_branch: zweig(EIGENER_PR, "cccc") }),
      lauf(200, { head_branch: zweig(9002, "eeee") }),
      lauf(EIGENE_ID, { head_branch: zweigC }),
    ],
    zweige: new Set([zweigC, zweig(9002, "eeee"), zweig(9002, "bbbb")]),
  });
  const { abgebrochen } = await abbrechenMit(w);
  assert.deepEqual(abgebrochen, [120], "nur der alte Lauf desselben PRs wird abgebrochen, der neue Lauf von B läuft weiter");
});

test("Überholte Läufe abbrechen: scheitert ein cancel mit 409 und einer mit 500, wird der nächste Kandidat trotzdem abgebrochen", async () => {
  const w = welt({
    laeufe: [eigenerLauf(), lauf(400, { head_branch: ALTER_ZWEIG }), lauf(401, { head_branch: ALTER_ZWEIG }), lauf(402, { head_branch: ALTER_ZWEIG })],
    cancelAntwort: { 400: status(409), 401: status(500) },
  });
  const { abgebrochen } = await abbrechenMit(w);
  assert.deepEqual(abgebrochen, [400, 401, 402], "jeder Kandidat bekommt sein cancel, auch nach 409 und 500");
});

test("Überholte Läufe abbrechen: ein Kandidat auf Seite 2 der Laufliste wird gefunden, alle Listenabfragen nutzen per_page=100", async () => {
  const neuere = Array.from({ length: 150 }, (_, i) => lauf(1000 + i, { head_branch: zweig(8000 + i, "abcd") }));
  const w = welt({ laeufe: [...neuere, eigenerLauf(), lauf(400, { head_branch: ALTER_ZWEIG })] });
  const { abgebrochen, anfragen } = await abbrechenMit(w);
  assert.deepEqual(abgebrochen, [400], "der ältere Lauf desselben PRs auf Seite 2 wird abgebrochen");
  const listen = anfragen.filter((a) => /\/(runs|jobs)$/.test(a.pfad) && a.methode === "GET");
  assert.ok(listen.length > 0);
  for (const liste of listen) assert.equal(liste.suche.get("per_page"), "100", liste.adresse);
});

test("Überholte Läufe abbrechen: jede Adresse beginnt mit https://api.github.com, auch mit gesetzter Basis-URL-Variable", async () => {
  const w = welt({ laeufe: [eigenerLauf(), lauf(400, { head_branch: ALTER_ZWEIG }), lauf(410)] });
  const { anfragen, abgebrochen } = await abbrechenMit(w, abbrechenEnv({ GITHUB_API_URL: FREMDE_BASIS }));
  assert.deepEqual(abgebrochen, [400, 410]);
  for (const anfrage of anfragen) assert.ok(anfrage.adresse.startsWith(`${GITHUB_API}/`), `Anfrage an ${anfrage.adresse}`);
});

test("Überholte Läufe abbrechen: jede Anfrage geht an das übergebene Repo mit dem übergebenen Token, auch wenn die Umgebung des Prozesses andere nennt", async (t) => {
  const umgebung = { GITHUB_REPOSITORY: "fremd/anderes-repo", GH_TOKEN: GITHUB_TOKEN_DER_UMGEBUNG, GITHUB_TOKEN: GITHUB_TOKEN_DER_UMGEBUNG };
  const vorher = { ...process.env };
  t.after(() => {
    for (const name of Object.keys(umgebung)) delete process.env[name];
    Object.assign(process.env, vorher);
  });
  Object.assign(process.env, umgebung);
  const w = welt({ laeufe: [eigenerLauf(), lauf(400, { head_branch: ALTER_ZWEIG })] });
  const { anfragen, abgebrochen } = await abbrechenMit(w, abbrechenEnv({ GITHUB_REPOSITORY: REPO, GH_TOKEN: TOKEN }));
  const anAndereRepos = anfragen.filter((anfrage) => !anfrage.pfad.startsWith(`/repos/${REPO}/`));
  assert.deepEqual(anAndereRepos.map((anfrage) => anfrage.adresse), [], "Anfragen an ein anderes Repo");
  assert.deepEqual([...new Set(anfragen.map((anfrage) => anfrage.anmeldung))], [`Bearer ${TOKEN}`], "Anmeldung aller Anfragen");
  assert.deepEqual(abgebrochen, [400]);
});

test("Überholte Läufe abbrechen: Fehlerzeilen nennen Lauf-ID und Status, nie das Token", async () => {
  const w = welt({
    laeufe: [eigenerLauf(), lauf(401, { head_branch: ALTER_ZWEIG }), lauf(410)],
    cancelAntwort: { 401: status(500) },
    zweigAntwort: { [FREMDER_ZWEIG]: status(500) },
  });
  const { ausgabe, abgebrochen } = await abbrechenMit(w);
  assert.deepEqual(abgebrochen, [401]);
  assert.match(ausgabe, /401/, "die Ausgabe nennt die Lauf-ID des gescheiterten cancel");
  assert.match(ausgabe, /500/, "die Ausgabe nennt den Statuscode");
  assert.ok(!ausgabe.includes(TOKEN), "das Token steht nie in der Ausgabe");
  assert.ok(!/authorization|bearer/i.test(ausgabe), "keine Kopfzeilen in der Ausgabe");
});

const BASIS_TABELLE = [
  ["abbrechen ignoriert die Variable", "abbrechen", { GITHUB_API_URL: FREMDE_BASIS }, GITHUB_API],
  ["abbrechen ohne Variable", "abbrechen", {}, GITHUB_API],
  ["messen nimmt die Variable", "messen", { GITHUB_API_URL: "http://127.0.0.1:9" }, "http://127.0.0.1:9"],
  ["messen ohne Variable", "messen", {}, GITHUB_API],
  ["unbekannter Modus ignoriert die Variable", "anders", { GITHUB_API_URL: FREMDE_BASIS }, GITHUB_API],
];

for (const [name, modus, env, erwartet] of BASIS_TABELLE) {
  test(`Überholte Läufe: basisUrl ${name}`, async () => {
    const { basisUrl } = await laden();
    assert.equal(typeof basisUrl, "function", "scripts/ci/ueberholt.mjs exportiert basisUrl(modus, env)");
    assert.equal(basisUrl(modus, env), erwartet);
  });
}

const zeit = (stunde, minute) => new Date(Date.UTC(2026, 10, 22, stunde, minute)).toISOString();

function messLauf(id, pr, { start, ende, conclusion = "success", ...felder }) {
  return lauf(id, {
    head_branch: zweig(pr, "abcd"),
    status: "completed",
    conclusion,
    created_at: zeit(...start),
    run_started_at: zeit(...start),
    updated_at: zeit(...ende),
    ...felder,
  });
}

const MESS_LAEUFE = [
  messLauf(10, 1, { start: [10, 0], ende: [10, 30] }),
  messLauf(20, 1, { start: [10, 10], ende: [10, 40] }),
  messLauf(11, 2, { start: [10, 0], ende: [10, 5], conclusion: "failure" }),
  messLauf(21, 2, { start: [10, 20], ende: [10, 50] }),
  messLauf(12, 3, { start: [10, 0], ende: [10, 15], conclusion: "cancelled" }),
  messLauf(22, 3, { start: [10, 5], ende: [10, 35] }),
  messLauf(13, 4, { start: [10, 0], ende: [10, 45], conclusion: "failure" }),
  messLauf(23, 4, { start: [10, 30], ende: [11, 0] }),
  messLauf(14, 5, { start: [10, 0], ende: [10, 10], conclusion: "cancelled" }),
  messLauf(30, 1, { start: [10, 0], ende: [12, 0], event: "pull_request", head_branch: "feature" }),
  messLauf(31, 1, { start: [10, 0], ende: [12, 0], path: ".github/workflows/freigabe.yml", name: "Freigabe-Prüfung", workflow_id: 2 }),
  messLauf(5, 1, { start: [0, 0], ende: [23, 0], created_at: "2026-11-21T09:00:00Z", run_started_at: "2026-11-21T09:00:00Z" }),
];

async function messenGegen(laeufe, von, bis) {
  const kopfzeilen = [];
  const server = createServer((anfrage, antwort) => {
    kopfzeilen.push(anfrage.headers.authorization ?? "");
    const adresse = new URL(anfrage.url, "http://attrappe");
    const ergebnis = antworte(welt({ laeufe }), { methode: anfrage.method, pfad: adresse.pathname, suche: adresse.searchParams });
    const ziel = ergebnis ?? json(418, { message: "unbekannt" });
    ziel.text().then((koerper) => {
      antwort.writeHead(ziel.status, { "content-type": "application/json" });
      antwort.end(koerper);
    });
  });
  await new Promise((fertig) => server.listen(0, "127.0.0.1", fertig));
  try {
    const basis = `http://127.0.0.1:${server.address().port}`;
    const env = { PATH: process.env.PATH, GITHUB_API_URL: basis, GITHUB_REPOSITORY: REPO, GH_TOKEN: TOKEN, GITHUB_TOKEN: TOKEN };
    const ergebnis = await skriptLauf("ueberholt.mjs messen", [process.execPath, SKRIPT, "messen", von, bis], { env });
    return { ...ergebnis, kopfzeilen };
  } finally {
    server.closeAllConnections();
    await new Promise((fertig) => server.close(fertig));
  }
}

function zeileMit(ausgabe, beschriftung) {
  const zeile = ausgabe.split("\n").find((z) => beschriftung.test(z));
  assert.ok(zeile, `messen gibt eine Zeile ${beschriftung} aus, erhalten: ${ausgabe}`);
  return zeile;
}

function zahlenIn(zeile) {
  return [...zeile.matchAll(/\d+(?:[.,]\d+)?/g)].map((t) => t[0]);
}

test("Überholte Läufe messen: die vier Werte nach der Methode (Reihenfolge nach ID, cancelled zählt nicht, Minuten Wanduhr)", { timeout: ZEITGRENZE_MS }, async () => {
  const { status, stdout, stderr, kopfzeilen } = await messenGegen(MESS_LAEUFE, "2026-11-22T00:00:00Z", "2026-11-22T23:59:59Z");
  assert.equal(status, 0, `messen endet mit Exit 0 (${stderr})`);
  assert.equal(zahlenIn(zeileMit(stdout, /Warteschlangen-Läufe/))[0], "9", "9 Warteschlangen-Läufe von ci.yml im Zeitraum");
  assert.equal(zahlenIn(zeileMit(stdout, /^(?!.*Laufminuten).*überholt/))[0], "2", "Lauf 10 und 13 sind überholt und zu Ende gelaufen, Lauf 12 war cancelled");
  assert.equal(zahlenIn(zeileMit(stdout, /abgebrochen/))[0], "2", "Lauf 12 und 14 sind abgebrochen");
  assert.deepEqual(zahlenIn(zeileMit(stdout, /Laufminuten/)).slice(0, 2), ["35", "225"], "20 + 15 Minuten nach der Überholung von 225 Laufminuten");
  assert.ok(kopfzeilen.every((kopf) => kopf === ""), "an eine andere Adresse als api.github.com geht nie ein Token");
});

test("Überholte Läufe messen: erreicht eine Abfrage 1000 Läufe, teilt messen den Zeitraum selbst und zählt alle", { timeout: ZEITGRENZE_MS }, async () => {
  const ANZAHL = 1200;
  const laeufe = Array.from({ length: ANZAHL }, (_, i) =>
    messLauf(100 + i, 10_000 + i, { start: [Math.floor(i / 60), i % 60], ende: [Math.floor(i / 60), (i % 60) + 1] }),
  );
  const { status, stdout, stderr } = await messenGegen(laeufe, "2026-11-22T00:00:00Z", "2026-11-22T23:59:59Z");
  assert.equal(status, 0, `messen endet mit Exit 0 (${stderr})`);
  assert.equal(zahlenIn(zeileMit(stdout, /Warteschlangen-Läufe/))[0], String(ANZAHL), "alle 1200 Läufe statt der ersten 1000");
  assert.equal(zahlenIn(zeileMit(stdout, /^(?!.*Laufminuten).*überholt/))[0], "0");
});

function job(name) {
  const gefunden = WORKFLOW.jobs[name];
  assert.ok(gefunden, `Job ${name} fehlt in ci.yml: er bricht überholte Warteschlangen-Läufe ab`);
  return gefunden;
}

function laeuftBei(name, ereignis, aktion) {
  const bedingung = job(name).if;
  if (bedingung === undefined) return true;
  const github = { event_name: ereignis, event: { action: aktion } };
  return Boolean(new Function("github", "always", "inputs", `return ${bedingung};`)(github, () => true, HERMES_EINGABEN));
}

test("CI ueberholt: der Job läuft nur bei merge_group", () => {
  assert.equal(laeuftBei("ueberholt", "merge_group", "checks_requested"), true);
  for (const [ereignis, aktion] of [["push", undefined], ["pull_request", "opened"], ["pull_request", "synchronize"], ["pull_request", "edited"]]) {
    assert.equal(laeuftBei("ueberholt", ereignis, aktion), false, `${ereignis} ${aktion ?? ""}`);
  }
});

const wartetAuf = (name) => [job(name).needs ?? []].flat();

test("CI ueberholt: scheitert das Abbrechen überholter Läufe, bleibt die CI grün", () => {
  assert.equal(job("ueberholt")["continue-on-error"], true, "ein Ausfall des Jobs macht den Lauf nicht rot");
  const wartende = Object.keys(WORKFLOW.jobs).filter((name) => wartetAuf(name).includes("ueberholt"));
  assert.deepEqual(wartende, [], "kein anderer Job hängt vom Ergebnis ab");
});

test("CI ueberholt: der Job beginnt sofort, ohne auf andere Jobs zu warten", () => {
  assert.deepEqual(wartetAuf("ueberholt"), []);
});

const HAELT_MERGE_NICHT_AUF = ["ueberholt", "mutanten", "mutation", "mutation-nach-merge"];

for (const [ort, ereignis] of [["am Pull Request", "pull_request"], ["in der Merge-Schlange", "merge_group"]]) {
  test(`CI: läuft ein Job ${ort}, wartet der Sammeljob CI auf sein Ergebnis, außer auf das Abbrechen und die Mutationsprüfung`, () => {
    const kontext = { github: EREIGNISSE[ereignis], inputs: HERMES_EINGABEN, needs: { verteilung: { outputs: { anzahl: "1" } } } };
    const laufende = Object.keys(WORKFLOW.jobs).filter((name) => name !== "ci" && laeuft(job(name).if, kontext));
    assert.ok(laufende.includes("tests"), `${ort} laufen: ${laufende.join(", ")}`);
    const ohneSammeljob = laufende.filter((name) => !HAELT_MERGE_NICHT_AUF.includes(name) && !wartetAuf("ci").includes(name));
    assert.deepEqual(ohneSammeljob, [], "Jobs, die rot sein können, ohne dass CI rot wird");
  });
}

test("CI ueberholt: nur dieser Job darf Läufe abbrechen, ohne eigene Angabe darf ein Job nur den Code lesen", () => {
  const darfAbbrechen = ({ permissions = WORKFLOW.permissions }) => permissions === "write-all" || permissions?.actions === "write";
  assert.deepEqual(Object.keys(WORKFLOW.jobs).filter((name) => darfAbbrechen(WORKFLOW.jobs[name])), ["ueberholt"], "Jobs mit actions: write");
  assert.deepEqual(WORKFLOW.permissions, { contents: "read" }, "Rechte eines Jobs ohne eigene Angabe");
});

test("CI ueberholt: der Job startet das Abbrechen aus dem Stand von master, nie aus dem des PR, und speichert keine Zugangsdaten", () => {
  const schritte = job("ueberholt").steps;
  const checkouts = schritte.filter((schritt) => String(schritt.uses ?? "").startsWith("actions/checkout@"));
  assert.deepEqual(checkouts.map((schritt) => [schritt.with?.ref, schritt.with?.["persist-credentials"]]), [["master", false]], "Stand und gespeicherte Zugangsdaten je Checkout");
  assert.ok(sparseErlaubt(checkouts[0], "scripts/ci/ueberholt.mjs"), "der Checkout enthält scripts/ci/ueberholt.mjs");
  assert.deepEqual(schritte.flatMap((schritt) => (schritt.run === undefined ? [] : [schritt.run.trim()])), ["node scripts/ci/ueberholt.mjs"], "gestartete Befehle");
});

test("CI ueberholt: kein npm, nie der Gruppen-Commit, GH_TOKEN nur im env des run-Schritts", () => {
  const ueberholt = job("ueberholt");
  const text = JSON.stringify(ueberholt);
  assert.ok(!/\bnpm\b/.test(text), "kein npm im Job");
  assert.ok(!text.includes("base_sha") && !text.includes("github.sha") && !text.includes("head_sha"), "nie der Gruppen-Commit");
  assert.equal(ueberholt.env?.GH_TOKEN, undefined);
  assert.equal(WORKFLOW.env?.GH_TOKEN, undefined);
  for (const schritt of ueberholt.steps) {
    const erwartet = schritt.run === undefined ? undefined : "${{ github.token }}";
    assert.equal(schritt.env?.GH_TOKEN, erwartet, schritt.name ?? schritt.uses);
  }
});

function mitOptionalemZugriff(ausdruck) {
  return ausdruck.split(/('[^']*')/).map((teil, index) => (index % 2 ? teil : teil.replace(/\.(?=[A-Za-z_])/g, "?."))).join("");
}

function concurrencyGruppe(github) {
  const teile = WORKFLOW.concurrency.group.split(/\$\{\{|\}\}/);
  return teile
    .map((teil, index) => (index % 2 ? String(new Function("github", "inputs", `return ${mitOptionalemZugriff(teil)};`)(github, HERMES_EINGABEN) ?? "") : teil))
    .join("");
}

test("CI ueberholt: concurrency für pull_request, Text-Läufe und push bleibt unverändert", () => {
  const PR_NUMMER = 7;
  const COMMIT = "abc";
  const pullRequest = (aktion) => ({ event_name: "pull_request", sha: COMMIT, event: { action: aktion, pull_request: { number: PR_NUMMER } } });
  assert.equal(concurrencyGruppe(pullRequest("synchronize")), `ci-${PR_NUMMER}`, "Gruppe des PR-Laufs");
  assert.equal(concurrencyGruppe(pullRequest("edited")), `ci-${PR_NUMMER}`, "Keine eigene Gruppe für einen Textlauf");
  assert.equal(concurrencyGruppe({ event_name: "push", sha: COMMIT, event: {} }), `ci-${COMMIT}`, "Gruppe des Push-Laufs");
  assert.equal(concurrencyGruppe({ event_name: "merge_group", sha: COMMIT, event: { action: "checks_requested" } }), `ci-${COMMIT}`, "Gruppe des Merge-Queue-Laufs");
  assert.equal(WORKFLOW.concurrency["cancel-in-progress"], "${{ github.event_name == 'pull_request' }}");
});

test("CODEOWNERS: /scripts/ci/ hat dieselben Owner wie /tools/", () => {
  const zeilen = CODEOWNERS.split("\n").map((zeile) => zeile.trim().split(/\s+/));
  const owner = (pfad) => zeilen.find(([erster]) => erster === pfad)?.slice(1);
  assert.ok(owner("/tools/")?.length > 0);
  assert.deepEqual(owner("/scripts/ci/"), owner("/tools/"), "/scripts/ci/ steht in .github/CODEOWNERS");
});

const WURZEL = fileURLToPath(new URL("../..", import.meta.url));
const PROCESS_ENV_ZEILE = "export const wert = process.env.X;\n";
const AUSNAHME_NAME = "ci-skripte-runner-umgebung";
const AUSNAHME_DATEIEN = ["scripts/ci/**"];
const BESTEHENDE_ABSCHALTER_DATEIEN = [["src/config.ts"], ["test/**"]];
const nachDateien = (links, rechts) => JSON.stringify(links).localeCompare(JSON.stringify(rechts));

const istAus = (einstellung) => {
  const stufe = Array.isArray(einstellung) ? einstellung[0] : einstellung;
  return stufe === "off" || stufe === 0;
};

async function processEnvMeldungen(datei) {
  const { ESLint } = await import("eslint");
  const eslint = new ESLint({ cwd: WURZEL });
  const [ergebnis] = await eslint.lintText(PROCESS_ENV_ZEILE, { filePath: `${WURZEL}${datei}` });
  return ergebnis.messages.filter((meldung) => meldung.ruleId === "no-restricted-properties");
}

test("ESLint: neben src/config.ts und test/** schaltet genau ein weiterer Block no-restricted-properties ab, er heißt ci-skripte-runner-umgebung und gilt nur für scripts/ci/**", async () => {
  const { default: konfiguration } = await import("../../eslint.config.js");
  const abschalter = konfiguration.filter((block) => istAus(block.rules?.["no-restricted-properties"]));
  assert.deepEqual(
    abschalter.map((block) => block.files).sort(nachDateien),
    [...BESTEHENDE_ABSCHALTER_DATEIEN, AUSNAHME_DATEIEN].sort(nachDateien),
    "neben src/config.ts und test/** schaltet genau ein Block process.env frei, nur für scripts/ci/**",
  );
  const [ausnahme] = abschalter.filter((block) => block.files.some((muster) => muster.startsWith("scripts")));
  assert.equal(ausnahme.name, AUSNAHME_NAME);
  assert.deepEqual(ausnahme.files, AUSNAHME_DATEIEN);
  assert.deepEqual(Object.keys(ausnahme.rules), ["no-restricted-properties"], "die Ausnahme schaltet nur no-restricted-properties ab");
});

test("ESLint: process.env ist unter scripts/ci/ erlaubt", async () => {
  const meldungen = await processEnvMeldungen("scripts/ci/beispiel.mjs");
  assert.deepEqual(meldungen, [], "unter scripts/ci/ liest das Skript die Runner-Umgebung über process.env");
});

for (const datei of ["scripts/beispiel.mjs", "scripts/last/beispiel.mjs", "tools/beispiel.mjs", "src/beispiel.js"]) {
  test(`ESLint: process.env bleibt in ${datei} verboten`, async () => {
    const meldungen = await processEnvMeldungen(datei);
    assert.equal(meldungen.length, 1, `${datei} meldet process.env weiter`);
  });
}
