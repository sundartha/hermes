import { pathToFileURL } from "node:url";

const GITHUB_API = "https://api.github.com";
const SEITENGROESSE = 100;
const API_HOECHSTENS_LAEUFE = 1000;
const ANFRAGE_FRIST_MS = 20_000;
const MS_JE_MINUTE = 60_000;
const MS_JE_SEKUNDE = 1000;
const PROZENT = 100;
const NACHKOMMA = 10;
const HALB = 2;
const HTTP_OK = 200;
const HTTP_FEHLT = 404;
const HTTP_SCHON_BEENDET = 409;
const ZWEIG_MUSTER = /^gh-readonly-queue\/master\/pr-(\d+)-/;
const ABBRECHBAR = new Set(["queued", "in_progress"]);

export function basisUrl(modus, env) {
  if (modus === "messen" && env.GITHUB_API_URL) return env.GITHUB_API_URL;
  return GITHUB_API;
}

export function zweigStatus(antwort) {
  if (antwort?.status === HTTP_FEHLT) return "fehlt";
  if (antwort?.status === HTTP_OK) return "da";
  return "unbekannt";
}

export function urteilFremd({ zweig, pr, ciJob }) {
  if (zweig === "da" || pr?.merged === true) return "gueltig";
  if (zweig !== "fehlt" || pr?.status !== HTTP_OK || pr.merged !== false) return "unbekannt";
  if (!ciJob) return "unbekannt";
  return ciJob.conclusion === "success" ? "gueltig" : "entfernt";
}

function prVonLauf(lauf) {
  const treffer = ZWEIG_MUSTER.exec(lauf.head_branch ?? "");
  return treffer ? Number(treffer[1]) : undefined;
}

export function zuAbbrechen({ eigenerLauf, eigenerZweig, laeufe, urteile }) {
  if (eigenerZweig !== "da") return [];
  const eigenerPr = prVonLauf(eigenerLauf);
  const ids = [];
  for (const kandidat of laeufe) {
    const pr = prVonLauf(kandidat);
    const infrage = pr !== undefined && kandidat.id < eigenerLauf.id && ABBRECHBAR.has(kandidat.status);
    if (infrage && (pr === eigenerPr || urteile[kandidat.id] === "entfernt")) ids.push(kandidat.id);
  }
  return ids;
}

function kopfzeilen(env, basis) {
  const kopf = { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" };
  const schluessel = env.GH_TOKEN ?? env.GITHUB_TOKEN;
  if (schluessel && basis === GITHUB_API) kopf.Authorization = `Bearer ${schluessel}`;
  return kopf;
}

function anfrager({ env, fetch, schreibe, basis }) {
  const repo = env.GITHUB_REPOSITORY;
  return async (methode, pfad) => {
    const adresse = `${basis}/repos/${repo}/${pfad}`;
    let antwort;
    try {
      antwort = await fetch(adresse, {
        method: methode,
        headers: kopfzeilen(env, basis),
        signal: AbortSignal.timeout(ANFRAGE_FRIST_MS),
      });
    } catch {
      schreibe(`${methode} ${pfad} -> kein Ergebnis (Fehler oder Frist)`);
      return { status: undefined };
    }
    const koerper = await antwort.json().catch(() => undefined);
    schreibe(`${methode} ${pfad} -> ${antwort.status}`);
    return { status: antwort.status, koerper };
  };
}

async function alleSeiten(frage, pfad, feld) {
  const trenner = pfad.includes("?") ? "&" : "?";
  const sammlung = [];
  let gesamt = 0;
  for (let seite = 1; ; seite += 1) {
    const antwort = await frage("GET", `${pfad}${trenner}per_page=${SEITENGROESSE}&page=${seite}`);
    const eintraege = antwort.status === HTTP_OK ? (antwort.koerper?.[feld] ?? []) : [];
    sammlung.push(...eintraege);
    gesamt = Math.max(gesamt, antwort.koerper?.total_count ?? 0);
    if (eintraege.length < SEITENGROESSE) return { sammlung, gesamt, vollstaendig: antwort.status === HTTP_OK };
  }
}

async function ciJobVon(frage, id) {
  const { sammlung, vollstaendig } = await alleSeiten(frage, `actions/runs/${id}/jobs`, "jobs");
  return vollstaendig ? sammlung.find((job) => job.name === "CI") : undefined;
}

async function urteilFuer(frage, kandidat) {
  const zweig = zweigStatus(await frage("GET", `branches/${kandidat.head_branch}`));
  if (zweig !== "fehlt") return urteilFremd({ zweig });
  const pr = await frage("GET", `pulls/${prVonLauf(kandidat)}`);
  const prUrteil = { status: pr.status, merged: pr.koerper?.merged };
  if (prUrteil.status !== HTTP_OK || prUrteil.merged !== false) return urteilFremd({ zweig, pr: prUrteil });
  return urteilFremd({ zweig, pr: prUrteil, ciJob: await ciJobVon(frage, kandidat.id) });
}

async function offeneLaeufe(frage) {
  const alle = [];
  for (const stand of ABBRECHBAR) {
    const { sammlung } = await alleSeiten(
      frage,
      `actions/workflows/ci.yml/runs?event=merge_group&status=${stand}`,
      "workflow_runs",
    );
    alle.push(...sammlung);
  }
  return alle;
}

async function urteileSammeln(frage, eigenerLauf, laeufe) {
  const eigenerPr = prVonLauf(eigenerLauf);
  const urteile = {};
  for (const kandidat of laeufe) {
    const pr = prVonLauf(kandidat);
    const fremd = pr !== undefined && pr !== eigenerPr && kandidat.id < eigenerLauf.id;
    if (fremd && ABBRECHBAR.has(kandidat.status)) urteile[kandidat.id] = await urteilFuer(frage, kandidat);
  }
  return urteile;
}

export async function abbrechen({ env, fetch, schreibe }) {
  const frage = anfrager({ env, fetch, schreibe, basis: basisUrl("abbrechen", env) });
  const eigenerZweig = env.GITHUB_REF.replace(/^refs\/heads\//, "");
  const eigenerLauf = { id: Number(env.GITHUB_RUN_ID), head_branch: eigenerZweig };
  const zweig = zweigStatus(await frage("GET", `branches/${eigenerZweig}`));
  if (zweig !== "da") {
    schreibe(`Lauf ${eigenerLauf.id}: eigener Zweig ${zweig}, nichts wird abgebrochen`);
    return;
  }
  const laeufe = await offeneLaeufe(frage);
  const urteile = await urteileSammeln(frage, eigenerLauf, laeufe);
  for (const id of zuAbbrechen({ eigenerLauf, eigenerZweig: zweig, laeufe, urteile })) {
    const antwort = await frage("POST", `actions/runs/${id}/cancel`);
    schreibe(`Lauf ${id}: Abbruch -> ${antwort.status === HTTP_SCHON_BEENDET ? "schon beendet" : (antwort.status ?? "kein Ergebnis")}`);
  }
}

function startVon(lauf) {
  return Date.parse(lauf.run_started_at ?? lauf.created_at);
}

function auswerten(laeufe) {
  const warteschlange = laeufe.filter((lauf) => prVonLauf(lauf) !== undefined);
  let ueberholt = 0;
  let abgebrochen = 0;
  let nachUeberholung = 0;
  let gesamt = 0;
  for (const lauf of warteschlange) {
    const ende = Date.parse(lauf.updated_at);
    gesamt += ende - startVon(lauf);
    if (lauf.conclusion === "cancelled") abgebrochen += 1;
    const neuere = warteschlange.filter((andere) => prVonLauf(andere) === prVonLauf(lauf) && andere.id > lauf.id);
    const fruehesterStart = Math.min(...neuere.map(startVon));
    if (lauf.status === "completed" && lauf.conclusion !== "cancelled" && fruehesterStart < ende) {
      ueberholt += 1;
      nachUeberholung += ende - fruehesterStart;
    }
  }
  return { anzahl: warteschlange.length, ueberholt, abgebrochen, nachUeberholung, gesamt };
}

function ausgabe(werte, schreibe) {
  const minuten = (ms) => Math.round(ms / MS_JE_MINUTE);
  const anteil = (teil, ganz) => (ganz === 0 ? 0 : Math.round((teil / ganz) * PROZENT * NACHKOMMA) / NACHKOMMA);
  schreibe(`Warteschlangen-Läufe: ${werte.anzahl}`);
  schreibe(`davon überholt und zu Ende gelaufen: ${werte.ueberholt} (${anteil(werte.ueberholt, werte.anzahl)} %)`);
  schreibe(`abgebrochene Läufe (alle Gründe): ${werte.abgebrochen}`);
  schreibe(
    `Laufminuten nach der Überholung (Wanduhr): ${minuten(werte.nachUeberholung)} von ${minuten(werte.gesamt)} (${anteil(werte.nachUeberholung, werte.gesamt)} %)`,
  );
}

async function laeufeImZeitraum(frage, von, bis) {
  const bereich = `${new Date(von).toISOString().replace(".000", "")}..${new Date(bis).toISOString().replace(".000", "")}`;
  const pfad = `actions/workflows/ci.yml/runs?event=merge_group&created=${bereich}`;
  const { sammlung, gesamt } = await alleSeiten(frage, pfad, "workflow_runs");
  if (gesamt < API_HOECHSTENS_LAEUFE || bis - von <= MS_JE_SEKUNDE) return sammlung;
  const mitte = von + Math.floor((bis - von) / HALB / MS_JE_SEKUNDE) * MS_JE_SEKUNDE;
  const vordere = await laeufeImZeitraum(frage, von, mitte);
  const hintere = await laeufeImZeitraum(frage, mitte + MS_JE_SEKUNDE, bis);
  return [...vordere, ...hintere];
}

export async function messen({ env, fetch, schreibe, von, bis }) {
  const frage = anfrager({ env, fetch, schreibe: () => undefined, basis: basisUrl("messen", env) });
  const laeufe = await laeufeImZeitraum(frage, Date.parse(von), Date.parse(bis));
  const eindeutig = [...new Map(laeufe.map((lauf) => [lauf.id, lauf])).values()];
  ausgabe(auswerten(eindeutig), schreibe);
}

const ARGUMENT_MODUS = 2;
const ARGUMENT_VON = 3;
const ARGUMENT_BIS = 4;

async function einstieg(argumente) {
  const modus = argumente[ARGUMENT_MODUS] ?? "abbrechen";
  const gemeinsam = { env: process.env, fetch: globalThis.fetch, schreibe: console.log };
  if (modus === "messen") {
    await messen({ ...gemeinsam, von: argumente[ARGUMENT_VON], bis: argumente[ARGUMENT_BIS] });
    return;
  }
  await abbrechen(gemeinsam);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await einstieg(process.argv);
}
