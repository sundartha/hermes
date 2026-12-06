import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { env } from "node:process";
import { fileURLToPath } from "node:url";

import { APPROVERS, FREIGABE_APP, IMPORT_PRAEFIX, QUELLDATEI, alleSeiten, api, apiSenden, entfernteZeilen, ereignis, geaenderteDateien, inhaltAn, jobLog } from "./github.mjs";

const LABEL = "verhalten-geaendert";
const GESCHUETZT = /^test\//;
const AUSGENOMMEN = new Set(["test/testbaenke-run.mjs"]);
const GELOESCHT = "D";
const GEAENDERT = "M";
const NEU = "A";
const EXIT_ROT = 1;
const FLACHE_TIEFE = 2;
const BEREICHS_TIEFE = 3;
const ZITAT_ABSCHNITT = "## Geänderte bestehende Testerwartung";
const ABSCHNITT_ENDE = /^## /m;
const ISSUE_VERKNUEPFUNG = /\b(?:Refs|Closes|Teil von) #(\d+)/gi;
const SCHREIBRECHTE = new Set(["admin", "maintain", "write"]);
const BOT_AUTOREN = new Set(["sundartha-agent[bot]", "sundartha-pruefer[bot]"]);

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

export function testschutzBefunde(basis, kopf) {
  const dateien = geaenderteDateien(basis, kopf);
  const verschoben = verschobeneDateien(dateien, basis, kopf);
  return dateien
    .filter(({ pfad }) => GESCHUETZT.test(pfad) && !AUSGENOMMEN.has(pfad) && !verschoben.has(pfad))
    .flatMap(({ status, pfad }) => {
      if (status === GELOESCHT) return [`${pfad}: bestehende Testdatei gelöscht`];
      if (status === NEU) return [];
      if (status !== GEAENDERT) return [`${pfad}: bestehende Testdatei durch etwas anderes ersetzt (Status ${status})`];
      const entfernt = entfernteZeilen(basis, pfad, kopf);
      return entfernt.length === 0 ? [] : [`${pfad}: ${entfernt.length} bestehende Zeilen geändert oder entfernt`];
    });
}

export const TESTSCHUTZ_AUSWEG = `Bestehende Tests dürfen nur ergänzt werden. Ändert der PR absichtlich Verhalten, setzt ${APPROVERS.join(" oder ")} das Label ${LABEL} am PR, oder der PR-Text zitiert unter "${ZITAT_ABSCHNITT}" den Satz aus dem verknüpften Issue (Refs/Closes/Teil von #N), der die Änderung verlangt.`;

export function freigabeDurch(letztes, dateien) {
  if (letztes?.event !== "labeled") return null;
  const wer = letztes.actor?.login;
  if (APPROVERS.includes(wer)) return wer;
  if (wer === FREIGABE_APP && dateien.length > 0 && dateien.every(({ pfad }) => GESCHUETZT.test(pfad))) return wer;
  return null;
}

function normalisiert(text) {
  return text.replace(/\s+/g, " ").trim();
}

function zitatAus(prText) {
  const start = prText.indexOf(ZITAT_ABSCHNITT);
  if (start === -1) return "";
  const rest = prText.slice(start + ZITAT_ABSCHNITT.length);
  const ende = rest.search(ABSCHNITT_ENDE);
  const abschnitt = ende === -1 ? rest : rest.slice(0, ende);
  const zeilen = abschnitt.split("\n").filter((zeile) => zeile.trimStart().startsWith(">"));
  return normalisiert(zeilen.map((zeile) => zeile.trimStart().slice(1)).join(" "));
}

function verknuepfteIssues(prText) {
  return [...new Set([...prText.matchAll(ISSUE_VERKNUEPFUNG)].map(([, nummer]) => Number(nummer)))];
}

function darfSchreiben(autor, rechte) {
  return BOT_AUTOREN.has(autor) || SCHREIBRECHTE.has(rechte[autor]);
}

function absage(quellen, rechte, ersterTestCommit) {
  if (quellen.length === 0) return "Zitat nicht im Issue";
  if (!quellen.some(({ autor }) => darfSchreiben(autor, rechte))) return "Zitat nicht von einem Autor mit Schreibrecht";
  return `Zitat jünger als der Commit (${ersterTestCommit})`;
}

export function zitatBelegt({ prText, issues, kommentare, rechte, ersterTestCommit }) {
  const nummern = verknuepfteIssues(prText);
  if (nummern.length === 0) return { belegt: false, grund: "Issue nicht verknüpft" };
  const zitat = zitatAus(prText);
  const grenze = Date.parse(ersterTestCommit);
  const quellen = [...issues, ...kommentare].filter(({ nummer, text }) => zitat !== "" && nummern.includes(nummer) && normalisiert(text).includes(zitat));
  const gueltig = quellen.find(({ autor, zeit }) => darfSchreiben(autor, rechte) && Date.parse(zeit) < grenze);
  if (gueltig !== undefined) return { belegt: true, nummer: gueltig.nummer };
  return { belegt: false, grund: absage(quellen, rechte, ersterTestCommit) };
}

function ersterTestCommit(basis, kopf, dateien) {
  const pfade = dateien.filter(({ status, pfad }) => status !== NEU && GESCHUETZT.test(pfad) && !AUSGENOMMEN.has(pfad)).map(({ pfad }) => pfad);
  const zeiten = execFileSync("git", ["log", "--format=%aI%n%cI", `${basis}..${kopf ?? "HEAD"}`, "--", ...pfade], { encoding: "utf8" }).split("\n").filter((zeile) => zeile !== "");
  return new Date(zeiten.length === 0 ? 0 : Math.min(...zeiten.map((zeit) => Date.parse(zeit)))).toISOString();
}

async function schreibrecht(login) {
  try {
    return (await api(`/collaborators/${login}/permission`)).permission;
  } catch {
    return "none";
  }
}

export async function zitatQuellen(prText, lesen, seiten) {
  const issues = [];
  const kommentare = [];
  for (const nummer of verknuepfteIssues(prText)) {
    const issue = await lesen(`/issues/${nummer}`);
    issues.push({ nummer, text: issue.body ?? "", autor: issue.user?.login, zeit: issue.updated_at });
    for (const kommentar of await seiten(`/issues/${nummer}/comments`)) {
      kommentare.push({ nummer, text: kommentar.body ?? "", autor: kommentar.user?.login, zeit: kommentar.updated_at });
    }
  }
  return { issues, kommentare };
}

async function durchZitat({ pr, basis, kopf, dateien }) {
  const prText = (await api(`/pulls/${pr}`)).body ?? "";
  const { issues, kommentare } = await zitatQuellen(prText, api, alleSeiten);
  const autoren = [...new Set([...issues, ...kommentare].map(({ autor }) => autor))];
  const rechte = Object.fromEntries(await Promise.all(autoren.map(async (autor) => [autor, await schreibrecht(autor)])));
  return zitatBelegt({ prText, issues, kommentare, rechte, ersterTestCommit: ersterTestCommit(basis, kopf, dateien) });
}

async function freigegebenVon(pr, dateien) {
  const ereignisse = await alleSeiten(`/issues/${pr}/events`);
  return freigabeDurch(ereignisse.filter(({ label }) => label?.name === LABEL).at(-1), dateien);
}

const WACKELIG = "wackelig";
const SAMMEL_JOB = "CI";
const ROT = "failure";
const ROTPROBE_JOB = "Rotprobe";
const MUTATION_PRAEFIX = "Mutation ";
const MUTATION_TEILE = 2;
const LAUF_ZAEHLER = /^Neulauf-Wackler Nr\. \d+: /;
const ERSTES_VORKOMMEN_ZAEHLT_MIT = 2;
const STABIL_SCHWELLE = 229;
const BOT_AUTOR = "github-actions[bot]";
const TITEL_PRAEFIX = "Wackelig: ";
const PR_JOBTITEL = /^Wackelig: (?:Abdeckung \d+\/\d+|Mutation \d+\/\d+|Rotprobe)$/;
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
  const teile = name.startsWith(MUTATION_PRAEFIX) ? name.slice(MUTATION_PRAEFIX.length).split("/") : [];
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

async function main() {
  if (process.argv.includes("--wackler")) {
    await wacklerErfassen({ lesen: api, alleSeiten, senden: apiSenden, log: jobLog }, env);
    return;
  }
  if (process.argv.includes("--stabil")) {
    await stabileWacklerSchliessen({ lesen: api, alleSeiten, senden: apiSenden });
    return;
  }
  const { pr, basis, kopf } = ereignis();
  const dateien = geaenderteDateien(basis, kopf);
  const befunde = testschutzBefunde(basis, kopf);
  if (befunde.length === 0) {
    console.log("Testschutz: bestehende Tests nur ergänzt.");
    return;
  }
  for (const befund of befunde) console.log(befund);
  const wer = await freigegebenVon(pr, dateien);
  if (wer !== null) {
    console.log(`Testschutz: Änderung bestehender Tests freigegeben von ${wer} (Label ${LABEL}).`);
    return;
  }
  const zitat = await durchZitat({ pr, basis, kopf, dateien });
  if (zitat.belegt) {
    console.log(`Testschutz: Änderung bestehender Tests durch Issue-Zitat belegt (#${zitat.nummer})`);
    return;
  }
  console.log(`Testschutz: ${zitat.grund}`);
  console.log(`Testschutz: ${TESTSCHUTZ_AUSWEG}`);
  process.exitCode = EXIT_ROT;
}

if (realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
