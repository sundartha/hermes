const API_DECKEL = 1000;
const GROESSTE_SEITE = 100;
const ARTEFAKT_PFAD = "/actions/artifacts";
const STANDARD_SEITE = 30;
const STUNDE = 3_600_000;
const HALBE_STUNDE = 1_800_000;
const MINUTE = 60_000;
const JETZT = Date.parse("2026-12-06T06:00:00Z");
export const BOT = "github-actions[bot]";
const LAUF_PFAD = "/actions/workflows/ci.yml/runs";
export const LAUF_LINK = "https://github.com/sundartha/hermes/actions/runs/900/attempts/2";
export const UMGEBUNG = { GITHUB_RUN_ID: "900", GITHUB_RUN_ATTEMPT: "2", GITHUB_SERVER_URL: "https://github.com", GITHUB_REPOSITORY: "sundartha/hermes" };
const ROTER_JOB = { id: 11, name: "Tests 3/12", conclusion: "failure" };
const LOG = [
  "2026-11-20T10:00:00.1234567Z # Subtest: /home/runner/work/hermes/hermes/test/anmeldung/sitzung.test.js",
  "2026-11-20T10:00:00.1234567Z     not ok 2 - Sitzung verfaellt nach Ablauf",
].join("\n");
export const TITEL = "Wackelig: test/anmeldung/sitzung.test.js";
export const ROTE_TESTS = "\n\nRote Tests laut Protokoll:\n- `Sitzung verfaellt nach Ablauf`";

export function vorLaeufen(anzahl) {
  return new Date(JETZT - anzahl * STUNDE - HALBE_STUNDE).toISOString();
}

function lauf(nummer, event, conclusion) {
  return { id: nummer, event, status: "completed", conclusion, created_at: new Date(JETZT - nummer * STUNDE + (event === "merge_group" && conclusion === "success" ? 0 : MINUTE)).toISOString() };
}

export function masterLaeufe(anzahl) {
  const gruene = Array.from({ length: anzahl }, (leer, i) => lauf(i + 1, "merge_group", "success"));
  const stoerer = Array.from({ length: anzahl }, (leer, i) => [lauf(i + 1, "pull_request", "success"), lauf(i + 1, "merge_group", "failure"), lauf(i + 1, "merge_group", "cancelled")]).flat();
  return [...gruene, ...stoerer].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
}

function bisZeitpunkt(created) {
  if (created === null) return Infinity;
  const zeit = Date.parse(created.replace(/^<=/, ""));
  if (!created.startsWith("<=") || Number.isNaN(zeit)) throw new Error(`Der GitHub-Nachbau kennt nur created=<=<Zeitpunkt>, bekommen: ${created}`);
  return zeit;
}

function laufSeite(laeufe, abfrage) {
  const event = abfrage.get("event");
  const status = abfrage.get("status");
  const bis = bisZeitpunkt(abfrage.get("created"));
  const passend = laeufe.filter((eintrag) => Date.parse(eintrag.created_at) <= bis && (event === null || eintrag.event === event) && (status === null || eintrag.conclusion === status || eintrag.status === status));
  const proSeite = Number(abfrage.get("per_page") ?? STANDARD_SEITE);
  const beginn = (Number(abfrage.get("page") ?? 1) - 1) * proSeite;
  const workflow_runs = beginn >= API_DECKEL ? [] : passend.slice(beginn, Math.min(beginn + proSeite, API_DECKEL));
  return { total_count: passend.length, workflow_runs };
}

function artefaktSeite(laeufe, mitAuswahl, abfrage) {
  const name = abfrage.get("name");
  const gekennzeichnet = laeufe.filter(({ id, event, conclusion }) => event === "merge_group" && conclusion === "success" && mitAuswahl.includes(id));
  const passend = name === null || name === "tests-auswahl" ? gekennzeichnet : [];
  const proSeite = Math.min(Number(abfrage.get("per_page") ?? STANDARD_SEITE), GROESSTE_SEITE);
  const beginn = (Number(abfrage.get("page") ?? 1) - 1) * proSeite;
  const artifacts = passend.slice(beginn, beginn + proSeite).map(({ id, created_at }) => ({ name: "tests-auswahl", created_at: new Date(Date.parse(created_at) + MINUTE).toISOString(), workflow_run: { id } }));
  return { total_count: passend.length, artifacts };
}

export function issue({ number, title = TITEL, autor = BOT, state = "open", state_reason = null, angelegt = vorLaeufen(0), labels = ["wackelig"] }) {
  return { number, title, state, state_reason, user: { login: autor }, labels: labels.map((name) => ({ name })), created_at: angelegt };
}

function issueListe(issues, abfrage) {
  const state = abfrage.get("state") ?? "open";
  const label = abfrage.get("labels");
  const autor = abfrage.get("creator");
  return issues.filter((eintrag) => (state === "all" || eintrag.state === state) && (autor === null || eintrag.user.login === autor) && (label === null || eintrag.labels.some(({ name }) => name === label)));
}

export function fakeGithub({ issues = [], kommentare = {}, ereignisse = {}, laeufe = [], mitAuswahl = [] }) {
  const gesendet = [];
  const antwort = (pfad) => {
    const adresse = new URL(pfad, "https://api.invalid");
    const { pathname, searchParams } = adresse;
    if (pathname === LAUF_PFAD) return laufSeite(laeufe, searchParams);
    if (pathname === ARTEFAKT_PFAD) return artefaktSeite(laeufe, mitAuswahl, searchParams);
    if (pathname === "/issues") return issueListe(issues, searchParams);
    if (pathname === "/actions/runs/900/attempts/1/jobs") return { jobs: [ROTER_JOB, { id: 13, name: "CI", conclusion: "failure" }] };
    const issueTreffer = /^\/issues\/(\d+)(\/comments|\/events|\/timeline)?$/.exec(pathname);
    if (issueTreffer === null) return [];
    const nummer = Number(issueTreffer[1]);
    if (issueTreffer[2] === "/comments") return kommentare[nummer] ?? [];
    if (issueTreffer[2] === undefined) return issues.find((eintrag) => eintrag.number === nummer);
    return ereignisse[nummer] ?? [];
  };
  return {
    gesendet,
    lesen: async (pfad) => antwort(pfad),
    alleSeiten: async (pfad) => {
      const daten = antwort(pfad);
      return Array.isArray(daten) ? daten : daten.workflow_runs ?? [];
    },
    log: async () => LOG,
    senden: async (pfad, methode, koerper) => {
      gesendet.push({ pfad, methode, koerper });
      return {};
    },
  };
}

export function neulauf(nummer, vor) {
  return { body: `Neulauf-Wackler Nr. ${nummer}: https://github.com/sundartha/hermes/actions/runs/1/attempts/2`, created_at: vorLaeufen(vor), user: { login: BOT } };
}
