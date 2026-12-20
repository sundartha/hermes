import { execFileSync, spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { env, stdout } from "node:process";
import { fileURLToPath } from "node:url";

import { alleSeiten, api, ereignis } from "./github.mjs";

const EXIT_ROT = 1;
const GIT_EXIT_NEIN = 1;
const KURZE_SHA_LAENGE = 7;
const GIT_PUFFER_BYTES = 268_435_456;
const SRC = "src/";
const OCTOPUS_MARKE = `${SRC}(Octopus-Merge `;
const ORDNER_MUSTER = /^(?:(?!\.\.?\/)[A-Za-z0-9._-]+\/)+$/;
export const TEST_APP = "sundartha-agent[bot]";
export const TEST_APP_MAIL = "340129717+sundartha-agent[bot]@users.noreply.github.com";
export const TESTBEREICH = /^(?:apps\/web\/)?test\//;
const MERGE_ELTERN = 2;
const NULL_SHA = /^0+$/;
const IM_VORAUS = new Set(["ahead", "identical"]);

function git(argumente) {
  return execFileSync("git", argumente, { encoding: "utf8", maxBuffer: GIT_PUFFER_BYTES, stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function zeilen(text) {
  return text.split("\n").filter((zeile) => zeile !== "");
}

function pfade(argumente) {
  return git([...argumente, "--name-only", "-z"]).split("\0").filter((pfad) => pfad !== "");
}

export function eigeneDateien(sha) {
  const eltern = git(["rev-list", "--parents", "-n", "1", sha]).split(" ").length - 1;
  if (eltern > MERGE_ELTERN) return [`${OCTOPUS_MARKE}${kurz(sha)} nicht prüfbar)`];
  if (eltern > 1) return pfade(["show", "--remerge-diff", "--no-renames", "--format=", sha]);
  return pfade(["diff-tree", "-r", "--no-renames", "--root", "--no-commit-id", sha]);
}

function commitsLesen(basis, kopf) {
  return zeilen(git(["rev-list", "--reverse", `${basis}..${kopf}`])).map((sha) => {
    const [autorName, autorMail, committerMail] = git(["log", "-1", "--format=%an%n%ae%n%ce", sha]).split("\n");
    return { sha, autorName, autorMail, committerMail };
  });
}

async function enthaeltCommit(commit, after) {
  const lauf = spawnSync("git", ["merge-base", "--is-ancestor", commit, after], { stdio: "ignore" });
  if (lauf.status === 0) return true;
  if (lauf.status === GIT_EXIT_NEIN) return false;
  return IM_VORAUS.has((await api(`/compare/${commit}...${after}`)).status);
}

export function echteQuellen() {
  return {
    pull: (nummer) => api(`/pulls/${nummer}`),
    commits: commitsLesen,
    eigeneDateien,
    pushes: (zweig) => alleSeiten(`/activity?ref=${encodeURIComponent(zweig)}&direction=asc`),
    enthaelt: enthaeltCommit,
  };
}

function kurz(sha) {
  return sha.slice(0, KURZE_SHA_LAENGE);
}

function fehlerText(fehler) {
  return String(fehler?.message ?? fehler).split("\n")[0];
}

function herkunftOrdner() {
  if (env.HERKUNFT_ORDNER === undefined) return [];
  const ordner = env.HERKUNFT_ORDNER.split(/\s+/).filter(Boolean);
  const schlecht = ordner.filter((eintrag) => !ORDNER_MUSTER.test(eintrag));
  if (ordner.length === 0 || schlecht.length > 0) {
    throw new Error(`HERKUNFT_ORDNER ungültig (nötig: Ordner aus Buchstaben, Ziffern, . _ - mit / am Ende, ohne Glob-Zeichen und ohne . oder ..): ${schlecht.join(" ") || "leer"}`);
  }
  return ordner;
}

function imPruefbereich(pfad) {
  if (pfad.startsWith(OCTOPUS_MARKE)) return true;
  const ordner = herkunftOrdner();
  if (ordner.length > 0) return ordner.some((anfang) => pfad.startsWith(anfang));
  return pfad.startsWith(SRC) || TESTBEREICH.test(pfad);
}

async function srcCommits(quellen, basis, kopf) {
  const gefunden = [];
  for (const commit of await quellen.commits(basis, kopf)) {
    const pfad = (await quellen.eigeneDateien(commit.sha)).find(imPruefbereich);
    if (pfad !== undefined) gefunden.push({ ...commit, pfad });
  }
  return gefunden;
}

function schreiberBefund({ sha, pfad, autorName, autorMail, committerMail }) {
  if (autorName === TEST_APP && autorMail === TEST_APP_MAIL && committerMail === TEST_APP_MAIL) return undefined;
  return `Commit ${kurz(sha)} ändert ${pfad} und stammt nicht vom Bausystem (Autor ${autorName} ${autorMail}, Committer ${committerMail}).`;
}

async function pusherBefund(commit, pushes, enthaelt) {
  const eintraege = pushes.filter(({ after, timestamp }) => after && !NULL_SHA.test(after) && timestamp);
  eintraege.sort((fruehere, spaetere) => Date.parse(fruehere.timestamp) - Date.parse(spaetere.timestamp));
  for (const { after, actor } of eintraege) {
    if (!(await enthaelt(commit.sha, after))) continue;
    if (actor?.login === TEST_APP) return undefined;
    return `Commit ${kurz(commit.sha)} ändert ${commit.pfad}, gepusht von ${actor?.login}, nicht vom Bausystem.`;
  }
  return `Commit ${kurz(commit.sha)} ändert ${commit.pfad}, aber kein Push dafür gefunden; Herkunft nicht belegbar.`;
}

function pullBefunde({ pull, repo, pr, pfad }) {
  const fork = pull.head?.repo?.full_name;
  if (fork !== repo) return { stopp: true, befunde: [`PR aus einem Fork (${fork}) ändert ${pfad}.`] };
  const oeffner = pull.user?.login;
  return { stopp: false, befunde: oeffner === TEST_APP ? [] : [`PR ${pr} ändert ${pfad} und wurde von ${oeffner} geöffnet, nicht vom Bausystem.`] };
}

async function commitBefunde(commits, pushes, enthaelt) {
  const befunde = [];
  for (const commit of commits) {
    const befund = schreiberBefund(commit) ?? (await pusherBefund(commit, pushes, enthaelt));
    if (befund !== undefined) befunde.push(befund);
  }
  return befunde;
}

async function pruefeHerkunft({ repo, pr, basis, kopf, quellen }) {
  herkunftOrdner();
  if (kopf === undefined) return ["Kopf des PRs nicht bestimmbar (kein Merge-Stand mit PR als zweitem Elternteil)."];
  const commits = await srcCommits(quellen, basis, kopf);
  if (commits.length === 0) return [];
  const pull = await quellen.pull(pr);
  const { stopp, befunde } = pullBefunde({ pull, repo, pr, pfad: commits[0].pfad });
  if (stopp) return befunde;
  const pushes = await quellen.pushes(pull.head.ref);
  return [...befunde, ...(await commitBefunde(commits, pushes, quellen.enthaelt))];
}

export async function srcHerkunftBefunde(umfeld) {
  try {
    return await pruefeHerkunft(umfeld);
  } catch (fehler) {
    return [`Herkunft von src/ nicht prüfbar: ${fehlerText(fehler)}`];
  }
}

async function main() {
  let stand = {};
  let gefunden = [];
  try {
    stand = ereignis();
  } catch (fehler) {
    gefunden = [`Kopf des PRs nicht bestimmbar: ${fehlerText(fehler)}`];
  }
  if (gefunden.length === 0) gefunden = await srcHerkunftBefunde({ repo: env.GITHUB_REPOSITORY, ...stand, quellen: echteQuellen() });
  for (const zeile of gefunden) stdout.write(`${zeile}\n`);
  if (gefunden.length > 0) process.exitCode = EXIT_ROT;
}

if (realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
