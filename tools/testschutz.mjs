import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync, realpathSync } from "node:fs";
import { env } from "node:process";
import { fileURLToPath } from "node:url";

import { IMPORT_PRAEFIX, QUELLDATEI, alleSeiten, api, apiSenden, entfernteZeilen, ereignis, geaenderteDateien, inhaltAn, jobLog } from "./github.mjs";

const GESCHUETZT = /^(?:apps\/web\/)?test\//;
const AUSGENOMMEN = new Set(["test/testbaenke-run.mjs"]);
const GELOESCHT = "D";
const GEAENDERT = "M";
const NEU = "A";
const EXIT_ROT = 1;
const FLACHE_TIEFE = 2;
const BEREICHS_TIEFE = 3;

const UEBERSPRUNGEN = String.raw`'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|` + "`(?:\\\\.|[^`\\\\])*`" + String.raw`|\/\/[^\n]*|\/\*[\s\S]*?\*\/`;
const RELATIVER_IMPORT = new RegExp(String.raw`(${UEBERSPRUNGEN})|${IMPORT_PRAEFIX}(?:\.\/|(\.\.\/))((?:\\.|(?!\3)[^\\\n])*)\3`, "g");

const OHNE_TEMPLATE = String.raw`'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|\/\/[^\n]*|\/\*[\s\S]*?\*\/`;
const AUSDRUCK = String.raw`\$\{(?:[^{}]|\{[^{}]*\})*\}`;
const TEMPLATE = "`(?:\\\\.|[^`\\\\$]|\\$(?!\\{)|" + AUSDRUCK + ")*`";
const REGEX_LITERAL = String.raw`(?<=[=(,:;!&|?{}\[]\s*)\/(?![\/*])(?:\\.|[^\/\\\n])+\/[a-z]*`;
const DATEIRELATIV = new RegExp(String.raw`(${REGEX_LITERAL})|${OHNE_TEMPLATE}|(${TEMPLATE})|(\x60)|(import\.meta\b|__dirname|__filename|\bimport\s*\(\s*\x60\.{1,2}\/)`, "g");
const TEMPLATE_AUSDRUCK = /\$\{((?:[^{}]|\{[^{}]*\})*)\}/g;

const PAAR = 2;
const ANFUEHRUNG = /["'\x60]|import\.meta\b|__dirname|__filename/;

function ungerade(ausdruck) {
  return ["\"", "'"].some((zeichen) => ausdruck.split(zeichen).length % PAAR === 0);
}

function hatDateirelativenPfad(inhalt) {
  return [...inhalt.matchAll(DATEIRELATIV)].some(([, regex, vorlage, einzeln, pfad]) => {
    if (regex !== undefined) return ANFUEHRUNG.test(regex);
    if (vorlage !== undefined) return [...vorlage.matchAll(TEMPLATE_AUSDRUCK)].some(([, ausdruck]) => ungerade(ausdruck) || hatDateirelativenPfad(ausdruck));
    return einzeln !== undefined || pfad !== undefined;
  });
}

function ordnerEinTieferAnweisung(...treffer) {
  const [, uebersprungen, vor, anfuehrung, aufwaerts = "", rest] = treffer;
  return uebersprungen ?? `${vor}${anfuehrung}../${aufwaerts}${rest}${anfuehrung}`;
}

function ordnerEinTiefer(inhalt, pfad) {
  return QUELLDATEI.test(pfad) ? inhalt.replace(RELATIVER_IMPORT, ordnerEinTieferAnweisung) : inhalt;
}

function istVerschiebung({ basis, kopf }, pfad, ziel) {
  const alt = inhaltAn(basis, pfad);
  return alt !== undefined && !hatDateirelativenPfad(alt) && ordnerEinTiefer(alt, pfad) === inhaltAn(kopf, ziel);
}

function istZiel(kandidat, name) {
  return kandidat.split("/").length === BEREICHS_TIEFE && kandidat.startsWith("test/") && kandidat.endsWith(`/${name}`);
}

function verschobeneDateien(dateien, basis, kopf) {
  const ziele = dateien.filter(({ status }) => status === NEU).map(({ pfad }) => pfad);
  const verschoben = new Set();
  const belegt = new Set();
  for (const { status, pfad } of dateien) {
    if (status !== GELOESCHT || pfad.split("/").length !== FLACHE_TIEFE) continue;
    const name = pfad.slice("test/".length);
    const ziel = ziele.find((kandidat) => !belegt.has(kandidat) && istZiel(kandidat, name) && istVerschiebung({ basis, kopf }, pfad, kandidat));
    if (ziel === undefined) continue;
    belegt.add(ziel);
    verschoben.add(pfad);
  }
  return verschoben;
}

function befundeJeDatei(basis, kopf) {
  const dateien = geaenderteDateien(basis, kopf);
  const verschoben = verschobeneDateien(dateien, basis, kopf);
  return dateien
    .filter(({ pfad }) => GESCHUETZT.test(pfad) && !AUSGENOMMEN.has(pfad) && !verschoben.has(pfad))
    .flatMap(({ status, pfad }) => {
      if (status === GELOESCHT) return [{ pfad, text: `${pfad}: bestehende Testdatei gelöscht`, entfernt: [] }];
      if (status === NEU) return [];
      if (status !== GEAENDERT) return [{ pfad, text: `${pfad}: bestehende Testdatei durch etwas anderes ersetzt (Status ${status})`, entfernt: [] }];
      const entfernt = entfernteZeilen(basis, pfad, kopf);
      return entfernt.length === 0 ? [] : [{ pfad, text: `${pfad}: ${entfernt.length} bestehende Zeilen geändert oder entfernt`, entfernt }];
    });
}

export function testschutzBefunde(basis, kopf) {
  return befundeJeDatei(basis, kopf).map(({ text }) => text);
}

export const TEST_APP = "sundartha-agent[bot]";
export const TEST_APP_MAIL = "340129717+sundartha-agent[bot]@users.noreply.github.com";
const TEST_COMMIT_TITEL = /^Tests für #\d+ Häppchen \d+ \(rot\)$/;

export const TESTSCHUTZ_AUSWEG = `Bestehende Tests dürfen nur ergänzt werden. Ändert der PR sie absichtlich, kommt die Änderung aus dem Test-Commit des Testschritts ("Tests für #<Issue> Häppchen <k> (rot)") in einem PR der App ${TEST_APP}, auf dem aktuellen Stand von master; die CI listet jede Änderung in der Zusammenfassung des Jobs Testschutz, das KI-Urteil der Prüf-Rolle prüft, dass sie aus dem Issue folgt.`;

function gitText(argumente) {
  return execFileSync("git", argumente, { encoding: "utf8" });
}

function istVorfahre(elter, basis) {
  try {
    execFileSync("git", ["merge-base", "--is-ancestor", elter, basis], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function blob(rev, pfad) {
  try {
    return gitText(["rev-parse", "--verify", "--quiet", `${rev}:${pfad}`]).trim();
  } catch {
    return undefined;
  }
}

function findeTestCommit(basis, kopf) {
  const zeilen = gitText(["log", "--first-parent", "--format=%H%x00%P%x00%an%x00%ae%x00%s", `${basis}..${kopf ?? "HEAD"}`]).split("\n").filter((zeile) => zeile !== "");
  const kandidaten = zeilen.map((zeile) => {
    const [commit, eltern, name, mail, titel] = zeile.split("\0");
    return { commit, elter: eltern.split(" ")[0], name, mail, titel };
  });
  const treffer = kandidaten.filter(({ name, mail, titel }) => name === TEST_APP && mail === TEST_APP_MAIL && TEST_COMMIT_TITEL.test(titel)).reverse();
  if (treffer.length === 0 || !istVorfahre(treffer[0].elter, basis)) return undefined;
  return treffer.map(({ commit, elter }) => ({ commit, elter }));
}

function sammlePfade(tests) {
  const deckung = new Set();
  const erster = new Map();
  const letzter = new Map();
  for (const test of tests) {
    const ausgabe = gitText(["diff-tree", "-r", "--no-renames", "--name-status", test.elter, test.commit, "--", "test", "apps/web/test"]);
    for (const zeile of ausgabe.split("\n").filter((eintrag) => eintrag !== "")) {
      const [status, pfad] = zeile.split("\t");
      if (AUSGENOMMEN.has(pfad)) continue;
      if (status === "M" || status === "D") deckung.add(pfad);
      if (!erster.has(pfad)) erster.set(pfad, test.elter);
      letzter.set(pfad, test.commit);
    }
  }
  return { deckung, erster, letzter };
}

function testCommitDeckt(basis, kopf, befundeneDateien) {
  const tests = findeTestCommit(basis, kopf);
  if (tests === undefined) return { ok: false, abweichend: befundeneDateien.map((pfad) => `${pfad}: kein gültiger Test-Commit des Testschritts`) };
  const { deckung, erster, letzter } = sammlePfade(tests);
  const stand = kopf ?? "HEAD";
  const abweichend = befundeneDateien.filter((pfad) => !deckung.has(pfad)).map((pfad) => `${pfad}: nicht vom Test-Commit geändert`);
  for (const pfad of deckung) {
    if (blob(basis, pfad) !== blob(erster.get(pfad), pfad)) abweichend.push(`${pfad}: master hat die Datei seit dem Test-Commit geändert, Testschritt neu laufen lassen`);
    else if (blob(stand, pfad) !== blob(letzter.get(pfad), pfad)) abweichend.push(`${pfad}: weicht vom Stand des Test-Commits ab`);
  }
  return { ok: abweichend.length === 0, abweichend };
}

function urteilText({ basis, kopf }, { ok, abweichend }, appPr) {
  const rot = !(ok && appPr);
  const text = uebersicht(basis, kopf);
  const zeilen = abweichend.map((zeile) => `- ${zeile}`).join("\n");
  const zusatz = abweichend.length === 0 ? "" : `\n\nAbweichend vom Test-Commit:\n${zeilen}`;
  return { text: rot ? `${text}${zusatz}\n\n${TESTSCHUTZ_AUSWEG}` : text, rot };
}

const UEBERSICHT_KOPF = "## Geänderte bestehende Tests";
const ZUSAMMENFASSUNG_GRENZE = 900_000;

export function uebersicht(basis, kopf) {
  const zeilen = befundeJeDatei(basis, kopf).map(({ text, entfernt }) => [`- ${text}`, ...entfernt.map((zeile) => `  - \`${zeile.trim().replaceAll("`", "'")}\``)].join("\n"));
  if (zeilen.length === 0) return undefined;
  return `${UEBERSICHT_KOPF}\n\nDie CI hat diese Änderungen an bestehenden Tests gefunden; entfernte Zeilen stehen darunter.\n\n${zeilen.join("\n")}`.slice(0, ZUSAMMENFASSUNG_GRENZE);
}

function pruefeDeckung(basis, kopf) {
  const befunde = befundeJeDatei(basis, kopf);
  if (befunde.length === 0) return undefined;
  return testCommitDeckt(basis, kopf, befunde.map(({ pfad }) => pfad));
}

const NUR_ERGAENZT = { text: "Testschutz: bestehende Tests nur ergänzt.", rot: false };

export async function testschutzUrteil(basis, kopf, prAutor) {
  const deckung = pruefeDeckung(basis, kopf);
  if (deckung === undefined) return NUR_ERGAENZT;
  const appPr = deckung.ok && (await prAutor?.()) === TEST_APP;
  return urteilText({ basis, kopf }, deckung, appPr);
}

export function testschutzUrteilLokal(basis, kopf) {
  const deckung = pruefeDeckung(basis, kopf);
  if (deckung === undefined) return NUR_ERGAENZT;
  return urteilText({ basis, kopf }, deckung, deckung.ok);
}

const WACKELIG = "wackelig";
const SAMMEL_JOB = "CI";
const ROT = "failure";
const ROTPROBE_JOB = "Rotprobe";
const MUTATION_PRAEFIX = "Mutation ";
const WIEDERHOLUNG_PRAEFIX = "Wiederholung ";
const MUTATION_TEILE = 2;
const LAUF_ZAEHLER = /^Neulauf-Wackler Nr\. \d+: /;
const ERSTES_VORKOMMEN_ZAEHLT_MIT = 2;
const STABIL_SCHWELLE = 229;
const BOT_AUTOR = "github-actions[bot]";
const TITEL_PRAEFIX = "Wackelig: ";
const PR_JOBTITEL = /^Wackelig: (?:Abdeckung \d+\/\d+|Mutation \d+\/\d+|Wiederholung \d+\/\d+|Rotprobe)$/;
const LAEUFE_PRO_SEITE = 100;
const ZEITSTEMPEL = /^\S+Z /;
const DATEI_ZEILE = /^# Subtest: (.+\.test\.[cm]?[jt]s)$/;
const TEST_ZEILE = /^(\s+)not ok \d+ - (.+?)(?: # .*)?$/;
const SPEC_ZEILE = /^\s*✗ (.+) \((\S+\.test\.[cm]?[jt]s):\d+:\d+\)$/;
const BASIS_ROT_ZEILE = /^Basis rot: (\S+) war bei /;
const TESTORDNER = /^.*?\/((?:apps\/web\/)?test\/)/;

function bereinigteZeile(roh) {
  return roh.replace(ZEITSTEMPEL, "").replace(/\r$/, "");
}

function basisRotName(zeile) {
  const datei = BASIS_ROT_ZEILE.exec(zeile)?.[1];
  return datei === undefined ? [] : [`${datei} (Mutation)`];
}

function speczeilenNamen(zeile) {
  const spec = SPEC_ZEILE.exec(zeile);
  return [...(spec === null ? [] : [`${spec[2].replace(TESTORDNER, "$1")} › ${spec[1]}`]), ...basisRotName(zeile)];
}

function rotTests(log, jobName) {
  const namen = [];
  let datei;
  let letzteTiefe = 0;
  for (const roh of log.split("\n")) {
    const zeile = bereinigteZeile(roh);
    const neueDatei = DATEI_ZEILE.exec(zeile)?.[1];
    if (neueDatei !== undefined) {
      datei = neueDatei.replace(TESTORDNER, "$1");
      letzteTiefe = 0;
    }
    namen.push(...speczeilenNamen(zeile));
    const treffer = TEST_ZEILE.exec(zeile);
    if (treffer === null) continue;
    const tiefe = treffer[1].length;
    const istEltern = tiefe < letzteTiefe;
    letzteTiefe = tiefe;
    if (!istEltern) namen.push(datei === undefined ? `${jobName} › ${treffer[2]}` : `${datei} › ${treffer[2]}`);
  }
  return namen.length === 0 ? [jobName] : namen;
}

function basisRotEintraege(log) {
  return log.split("\n").flatMap((roh) => basisRotName(bereinigteZeile(roh)));
}

function istZahl(teil) {
  return String(Number(teil)) === teil;
}

function istPrTextJob(name) {
  if (name === ROTPROBE_JOB) return true;
  const praefix = [MUTATION_PRAEFIX, WIEDERHOLUNG_PRAEFIX].find((kandidat) => name.startsWith(kandidat));
  const teile = praefix ? name.slice(praefix.length).split("/") : [];
  return teile.length === MUTATION_TEILE && teile.every(istZahl);
}

function wacklerEintraege(job, log) {
  return istPrTextJob(job.name) ? basisRotEintraege(log) : rotTests(log, job.name);
}

function wacklerTitel(versuche, logs) {
  const titel = new Set();
  for (const { jobs } of versuche) {
    for (const job of jobs.filter(({ conclusion, name }) => conclusion === ROT && name !== SAMMEL_JOB)) {
      for (const eintrag of wacklerEintraege(job, logs[job.id] ?? "")) titel.add(`Wackelig: ${eintrag}`);
    }
  }
  return [...titel];
}

function istBotWackelIssue(issue) {
  return issue.user?.login === BOT_AUTOR && issue.title.startsWith(TITEL_PRAEFIX);
}

function neuesterBotIssue(issues, title) {
  const treffer = issues.filter((issue) => issue.title === title);
  return treffer.reduce((neuester, issue) => (neuester === undefined || issue.number > neuester.number ? issue : neuester), undefined);
}

function folgeKommentar(issue, laufLink) {
  return `Neulauf-Wackler Nr. ${issue.laeufe + ERSTES_VORKOMMEN_ZAEHLT_MIT}: ${laufLink}`;
}

export function wacklerAuswerten({ versuche, logs, offeneIssues, geschlosseneIssues = [], laufLink }) {
  return wacklerTitel(versuche, logs).map((title) => {
    const offen = offeneIssues.find((issue) => issue.title === title);
    if (offen !== undefined) return { kommentieren: { nummer: offen.number, body: folgeKommentar(offen, laufLink) } };
    const geschlossen = neuesterBotIssue(geschlosseneIssues, title);
    if (geschlossen !== undefined) return { wiedereroeffnen: { nummer: geschlossen.number, body: folgeKommentar(geschlossen, laufLink) } };
    return { anlegen: { title, labels: [WACKELIG], body: `Neulauf-Wackler Nr. 1: ${laufLink}` } };
  });
}

async function mitLaeufen(github, { number, title }) {
  const kommentare = await github.alleSeiten(`/issues/${number}/comments`);
  return { number, title, laeufe: kommentare.filter(({ body }) => LAUF_ZAEHLER.test(body)).length };
}

async function offeneWackler(github) {
  const offene = await github.alleSeiten(`/issues?state=open&labels=${WACKELIG}`);
  return Promise.all(offene.map((issue) => mitLaeufen(github, issue)));
}

async function geschlosseneWackler(github, titel) {
  const geschlossene = (await github.alleSeiten(`/issues?state=closed&labels=${WACKELIG}`)).filter(istBotWackelIssue);
  const treffer = titel.map((title) => neuesterBotIssue(geschlossene, title)).filter((issue) => issue !== undefined);
  return Promise.all(treffer.map((issue) => mitLaeufen(github, issue)));
}

function letzterVorfall({ issue, kommentare, ereignisse }) {
  const zeiten = [
    issue.created_at,
    ...kommentare.filter(({ body }) => LAUF_ZAEHLER.test(body)).map(({ created_at }) => created_at),
    ...ereignisse.filter(({ event, actor }) => event === "reopened" && actor?.login !== BOT_AUTOR).map(({ created_at }) => created_at),
  ];
  return Math.max(...zeiten.map((zeit) => Date.parse(zeit)));
}

export function stabilAuswerten({ kandidaten, laeufe, schwelle = STABIL_SCHWELLE }) {
  const zeiten = laeufe.map(({ created_at }) => Date.parse(created_at));
  return kandidaten.flatMap(({ nummer, vorfall }) => {
    const anzahl = zeiten.filter((zeit) => zeit > vorfall).length;
    if (anzahl < schwelle) return [];
    const zahl = anzahl === zeiten.length ? `mindestens ${anzahl}` : String(anzahl);
    return [{ nummer, body: `Stabil: ${zahl} grüne Läufe auf master seit dem letzten Vorfall (Schwellwert ${schwelle}).` }];
  });
}

async function masterLaeufe(github, bis) {
  const laeufe = [];
  for (let nummer = 1; ; nummer += 1) {
    const { workflow_runs: seite } = await github.lesen(`/actions/workflows/ci.yml/runs?event=merge_group&status=success&per_page=${LAEUFE_PRO_SEITE}&page=${nummer}`);
    laeufe.push(...seite);
    if (seite.length === 0 || seite.some(({ created_at }) => Date.parse(created_at) <= bis)) return laeufe;
  }
}

async function stabilKandidat(github, issue) {
  const [kommentare, ereignisse] = await Promise.all([github.alleSeiten(`/issues/${issue.number}/comments`), github.alleSeiten(`/issues/${issue.number}/events`)]);
  return { nummer: issue.number, vorfall: letzterVorfall({ issue, kommentare, ereignisse }) };
}

export async function stabileWacklerSchliessen(github) {
  const offene = await github.alleSeiten(`/issues?state=open&labels=${WACKELIG}`);
  const anwaerter = offene.filter((issue) => istBotWackelIssue(issue) && !PR_JOBTITEL.test(issue.title));
  if (anwaerter.length === 0) return;
  const kandidaten = await Promise.all(anwaerter.map((issue) => stabilKandidat(github, issue)));
  const laeufe = await masterLaeufe(github, Math.min(...kandidaten.map(({ vorfall }) => vorfall)));
  for (const { nummer, body } of stabilAuswerten({ kandidaten, laeufe })) {
    await github.senden(`/issues/${nummer}/comments`, "POST", { body });
    await github.senden(`/issues/${nummer}`, "PATCH", { state: "closed", state_reason: "completed" });
  }
}

async function fruehereVersuche(github, umgebung) {
  const aktuell = Number(umgebung.GITHUB_RUN_ATTEMPT);
  const nummern = Array.from({ length: aktuell - 1 }, (leer, i) => i + 1);
  return Promise.all(nummern.map(async (versuch) => {
    const { jobs } = await github.lesen(`/actions/runs/${umgebung.GITHUB_RUN_ID}/attempts/${versuch}/jobs?per_page=100`);
    return { versuch, jobs };
  }));
}

export async function wacklerErfassen(github, umgebung) {
  if (Number(umgebung.GITHUB_RUN_ATTEMPT) <= 1) return;
  const versuche = await fruehereVersuche(github, umgebung);
  const logs = {};
  for (const { jobs } of versuche) {
    for (const job of jobs.filter(({ conclusion, name }) => conclusion === ROT && name !== SAMMEL_JOB)) logs[job.id] = await github.log(job.id);
  }
  const laufLink = `${umgebung.GITHUB_SERVER_URL}/${umgebung.GITHUB_REPOSITORY}/actions/runs/${umgebung.GITHUB_RUN_ID}/attempts/${umgebung.GITHUB_RUN_ATTEMPT}`;
  const offeneIssues = await offeneWackler(github);
  const geschlosseneIssues = await geschlosseneWackler(github, wacklerTitel(versuche, logs));
  const aktionen = wacklerAuswerten({ versuche, logs, offeneIssues, geschlosseneIssues, laufLink });
  for (const { anlegen, kommentieren, wiedereroeffnen } of aktionen) {
    if (anlegen !== undefined) await github.senden("/issues", "POST", anlegen);
    if (wiedereroeffnen !== undefined) await github.senden(`/issues/${wiedereroeffnen.nummer}`, "PATCH", { state: "open" });
    const kommentar = kommentieren ?? wiedereroeffnen;
    if (kommentar !== undefined) await github.senden(`/issues/${kommentar.nummer}/comments`, "POST", { body: kommentar.body });
  }
}

const NACH_MERGE_TITEL = "Mutation nach dem Merge: #";
const NACH_MERGE_LABELS = ["bau:los", "bereich:tests"];
const ZAEHL_JOB = "Mutanten zählen";
const TEIL_JOB = /^Mutation \d+\/\d+$/;
const ZAEHLEN_OHNE_BEFUND = new Set(["success", "skipped"]);
const NUR_NULLEN = /^0+$/;
const LOG_FEHLT = /HTTP 404$/;
const COMMITS_PRO_SEITE = 100;
const NICHT_GETOETET = /^\| `(src\/[^`|\s]+):(\d+)\/(\d+)` \| `([^`|]*)` \| (überlebt|nicht geprüft \(Frist\)|ohne Ergebnis)/;

async function pushCommits(github, { PUSH_VORHER: vorher, PUSH_NACHHER: nachher }) {
  if (NUR_NULLEN.test(vorher)) return [nachher];
  const shas = [];
  for (let seite = 1; ; seite += 1) {
    const { total_commits: gesamt, commits } = await github.lesen(`/compare/${vorher}...${nachher}?per_page=${COMMITS_PRO_SEITE}&page=${seite}`);
    shas.push(...commits.map(({ sha }) => sha));
    if (commits.length === 0 || shas.length >= gesamt) return shas;
  }
}

function istAufMasterGemergt({ merged_at: gemergt, base }) {
  return Boolean(gemergt) && base.ref === "master";
}

async function gemergtePrs(github, umgebung) {
  if (umgebung.GITHUB_EVENT_NAME === "pull_request") return [await github.lesen(`/pulls/${umgebung.PR_NUMMER}`)].filter(istAufMasterGemergt);
  const jeNummer = new Map();
  for (const sha of await pushCommits(github, umgebung)) {
    for (const pr of await github.alleSeiten(`/commits/${sha}/pulls`)) jeNummer.set(pr.number, pr);
  }
  return [...jeNummer.values()].filter(istAufMasterGemergt);
}

async function letzterPrLauf(github, kopf) {
  const { workflow_runs: laeufe } = await github.lesen(`/actions/workflows/ci.yml/runs?head_sha=${kopf}&event=pull_request&per_page=${LAEUFE_PRO_SEITE}`);
  return laeufe.toSorted((erster, zweiter) => Date.parse(zweiter.created_at) - Date.parse(erster.created_at))[0];
}

async function logOderLeer(github, jobId) {
  try {
    return await github.log(jobId);
  } catch (fehler) {
    if (!LOG_FEHLT.test(fehler.message)) throw fehler;
    return "";
  }
}

function ohneErgebnis({ name, conclusion }) {
  return { ausfall: `- ${name}: kein Ergebnis (${conclusion})` };
}

function mutantenBefund(zeile) {
  const treffer = NICHT_GETOETET.exec(zeile);
  if (treffer === null) return [];
  const [, datei, nummer, id, mutation, ergebnis] = treffer;
  return [{ mutant: `| \`${datei}:${nummer}/${id}\` | \`${datei}\` | ${nummer} | \`${mutation}\` | ${ergebnis} |` }];
}

async function jobBefunde(github, job) {
  if (job.name === ZAEHL_JOB) return ZAEHLEN_OHNE_BEFUND.has(job.conclusion) ? [] : [ohneErgebnis(job)];
  const zeilen = (await logOderLeer(github, job.id)).split("\n").map(bereinigteZeile);
  const kopf = zeilen.findLastIndex((zeile) => zeile.startsWith(`### ${job.name} `));
  if (kopf >= 0) return zeilen.slice(kopf).flatMap(mutantenBefund);
  return job.conclusion === "success" ? [] : [ohneErgebnis(job)];
}

function nachMergeText(pr, lauf, befunde) {
  const mutanten = befunde.flatMap(({ mutant }) => mutant ?? []);
  const ausfaelle = befunde.flatMap(({ ausfall }) => ausfall ?? []);
  return [
    `Kurz: Nach dem Merge von #${pr.number} ist offen, ob die Tests jede geänderte Zeile wirklich prüfen.`,
    "",
    `PR: ${pr.html_url}`,
    `Mutationslauf auf dem letzten Stand: ${lauf.html_url}`,
    "",
    ...(mutanten.length > 0 ? ["| Schlüssel | Datei | Zeile | Mutation | Ergebnis |", "|---|---|---|---|---|", ...mutanten, ""] : []),
    ...(ausfaelle.length > 0 ? [...ausfaelle, ""] : []),
    "Auftrag: Für jeden überlebenden Mutanten einen Test schreiben, der ihn tötet, oder feststellen, dass er harmlos ist. Danach dieses Issue schließen.",
  ].join("\n");
}

async function issueNummern(github, title) {
  const issues = await github.alleSeiten(`/issues?state=all&creator=${encodeURIComponent(BOT_AUTOR)}`);
  return issues.filter((issue) => issue.pull_request === undefined && issue.title === title).map(({ number }) => number);
}

async function issueEinmalAnlegen(github, title, body) {
  if ((await issueNummern(github, title)).length > 0) return;
  const { number } = await github.senden("/issues", "POST", { title, labels: NACH_MERGE_LABELS, body });
  const aelteste = Math.min(number, ...(await issueNummern(github, title)));
  if (aelteste === number) return;
  await github.senden(`/issues/${number}/comments`, "POST", { body: `Doppelt zu #${aelteste}` });
  await github.senden(`/issues/${number}`, "PATCH", { state: "closed", state_reason: "not_planned" });
}

async function prNachMergeAuswerten(github, umgebung, pr) {
  const imPrLauf = umgebung.GITHUB_EVENT_NAME === "pull_request";
  const lauf = await letzterPrLauf(github, pr.head.sha);
  if (lauf === undefined || (imPrLauf && String(lauf.id) !== umgebung.GITHUB_RUN_ID)) return;
  const { jobs } = await github.lesen(`/actions/runs/${lauf.id}/jobs?per_page=100&filter=latest`);
  const mutationsJobs = jobs.filter(({ name }) => name === ZAEHL_JOB || TEIL_JOB.test(name));
  if (!imPrLauf && mutationsJobs.some(({ status }) => status !== "completed")) return;
  const befunde = (await Promise.all(mutationsJobs.map((job) => jobBefunde(github, job)))).flat();
  if (befunde.length > 0) await issueEinmalAnlegen(github, `${NACH_MERGE_TITEL}${pr.number}`, nachMergeText(pr, lauf, befunde));
}

export async function mutationNachMerge(github, umgebung) {
  const fehler = [];
  for (const pr of await gemergtePrs(github, umgebung)) {
    try {
      await prNachMergeAuswerten(github, umgebung, pr);
    } catch (ursache) {
      fehler.push(new Error(`#${pr.number}: ${ursache.message}`, { cause: ursache }));
    }
  }
  if (fehler.length > 0) throw new AggregateError(fehler, `Mutation nach dem Merge gescheitert bei ${fehler.map(({ message }) => message).join("; ")}`);
}

async function main() {
  if (process.argv.includes("--mutation-nach-merge")) {
    await mutationNachMerge({ lesen: api, alleSeiten, senden: apiSenden, log: jobLog }, env);
    return;
  }
  if (process.argv.includes("--wackler")) {
    await wacklerErfassen({ lesen: api, alleSeiten, senden: apiSenden, log: jobLog }, env);
    return;
  }
  if (process.argv.includes("--stabil")) {
    await stabileWacklerSchliessen({ lesen: api, alleSeiten, senden: apiSenden });
    return;
  }
  const { basis, kopf, pr } = ereignis();
  const daten = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8"));
  const prAutor = daten.merge_group ? async () => (await api(`/pulls/${pr}`)).user?.login : () => daten.pull_request.user?.login;
  const { text, rot } = await testschutzUrteil(basis, kopf, prAutor);
  console.log(text);
  if (rot) process.exitCode = EXIT_ROT;
  if (env.GITHUB_STEP_SUMMARY !== undefined && text.startsWith(UEBERSICHT_KOPF)) appendFileSync(env.GITHUB_STEP_SUMMARY, `${text}\n`);
}

if (realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
