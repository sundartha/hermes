import { realpathSync } from "node:fs";
import { env } from "node:process";
import { fileURLToPath } from "node:url";

import { alleSeiten, api, apiSenden, jobLog } from "./github.mjs";
import { datenAusZeilen, OHNE_ERGEBNIS } from "./mutation-ergebnis.mjs";

const EXIT_ROT = 1;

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
const BASIS_ROT_TEST = "Mutation: ohne eingebauten Fehler rot";
const TESTORDNER = /^.*?\/((?:apps\/web\/)?test\/)/;
const PRAEFIX_DES_AUFRUFERS = /^.+? \/ /;

function bereinigteZeile(roh) {
  return roh.replace(ZEITSTEMPEL, "").replace(/\r$/, "");
}

function basisRotEintrag(zeile) {
  const datei = BASIS_ROT_ZEILE.exec(zeile)?.[1];
  return datei === undefined ? [] : [{ stelle: datei, test: BASIS_ROT_TEST }];
}

function ohneArbeitsordner(pfad) {
  const arbeitsordner = env.GITHUB_WORKSPACE;
  if (arbeitsordner && pfad.startsWith(`${arbeitsordner}/`)) return pfad.slice(arbeitsordner.length + 1);
  return pfad.replace(TESTORDNER, "$1");
}

function kurzerJobName(name) {
  return name.replace(PRAEFIX_DES_AUFRUFERS, "");
}

function speczeilenEintraege(zeile) {
  const spec = SPEC_ZEILE.exec(zeile);
  return [...(spec === null ? [] : [{ stelle: ohneArbeitsordner(spec[2]), test: spec[1] }]), ...basisRotEintrag(zeile)];
}

function rotTests(log, jobName) {
  const eintraege = [];
  let datei;
  let letzteTiefe = 0;
  for (const roh of log.split("\n")) {
    const zeile = bereinigteZeile(roh);
    const neueDatei = DATEI_ZEILE.exec(zeile)?.[1];
    if (neueDatei !== undefined) {
      datei = ohneArbeitsordner(neueDatei);
      letzteTiefe = 0;
    }
    eintraege.push(...speczeilenEintraege(zeile));
    const treffer = TEST_ZEILE.exec(zeile);
    if (treffer === null) continue;
    const tiefe = treffer[1].length;
    const istEltern = tiefe < letzteTiefe;
    letzteTiefe = tiefe;
    if (!istEltern) eintraege.push(datei === undefined ? { stelle: `${jobName} › ${treffer[2]}` } : { stelle: datei, test: treffer[2] });
  }
  return eintraege.length === 0 ? [{ stelle: jobName }] : eintraege;
}

function basisRotEintraege(log) {
  return log.split("\n").flatMap((roh) => basisRotEintrag(bereinigteZeile(roh)));
}

function istZahl(teil) {
  return String(Number(teil)) === teil;
}

function istPrTextJob(name) {
  const kurz = kurzerJobName(name);
  if (kurz === ROTPROBE_JOB) return true;
  const praefix = [MUTATION_PRAEFIX, WIEDERHOLUNG_PRAEFIX].find((kandidat) => kurz.startsWith(kandidat));
  const teile = praefix ? kurz.slice(praefix.length).split("/") : [];
  return teile.length === MUTATION_TEILE && teile.every(istZahl);
}

function wacklerEintraege(job, log) {
  return istPrTextJob(job.name) ? basisRotEintraege(log) : rotTests(log, kurzerJobName(job.name));
}

function wacklerJeTitel(versuche, logs) {
  const roteJobs = versuche.flatMap(({ jobs }) => jobs).filter(({ conclusion, name }) => conclusion === ROT && kurzerJobName(name) !== SAMMEL_JOB);
  const eintraege = roteJobs.flatMap((job) => wacklerEintraege(job, logs[job.id] ?? ""));
  return [...Map.groupBy(eintraege, ({ stelle }) => `${TITEL_PRAEFIX}${stelle}`)].map(([title, gruppe]) => ({
    title,
    tests: [...new Set(gruppe.flatMap(({ test }) => test ?? []))],
  }));
}

function istBotWackelIssue(issue) {
  return issue.user?.login === BOT_AUTOR && issue.title.startsWith(TITEL_PRAEFIX);
}

function neuesterBotIssue(issues, title) {
  const treffer = issues.filter((issue) => issue.title === title);
  return treffer.reduce((neuester, issue) => (neuester === undefined || issue.number > neuester.number ? issue : neuester), undefined);
}

function vorfallText(nummer, laufLink, tests) {
  const liste = tests.length === 0 ? [] : ["", "Rote Tests laut Protokoll:", ...tests.map((test) => `- ${alsCode(test)}`)];
  return [`Neulauf-Wackler Nr. ${nummer}: ${laufLink}`, ...liste].join("\n");
}

export function wacklerAuswerten({ versuche, logs, offeneIssues, geschlosseneIssues = [], laufLink }) {
  return wacklerJeTitel(versuche, logs).map(({ title, tests }) => {
    const folgeKommentar = ({ number, laeufe }) => ({ nummer: number, body: vorfallText(laeufe + ERSTES_VORKOMMEN_ZAEHLT_MIT, laufLink, tests) });
    const offen = offeneIssues.find((issue) => issue.title === title);
    if (offen !== undefined) return { kommentieren: folgeKommentar(offen) };
    const geschlossen = neuesterBotIssue(geschlosseneIssues, title);
    if (geschlossen !== undefined) return { wiedereroeffnen: folgeKommentar(geschlossen) };
    return { anlegen: { title, labels: [WACKELIG], body: vorfallText(1, laufLink, tests) } };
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
  if (titel.length === 0) return [];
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

function ciDatei(umgebung) {
  return encodeURIComponent(umgebung.CI_DATEI || "ci.yml");
}

async function masterLaeufe(github, bis, umgebung) {
  const laeufe = new Map();
  let bisAeltestenGelesenen = "";
  for (;;) {
    const { workflow_runs: seite } = await github.lesen(`/actions/workflows/${ciDatei(umgebung)}/runs?event=merge_group&status=success&per_page=${LAEUFE_PRO_SEITE}${bisAeltestenGelesenen}`);
    const bekannte = laeufe.size;
    for (const lauf of seite) laeufe.set(lauf.id, lauf);
    if (laeufe.size === bekannte || seite.some(({ created_at }) => Date.parse(created_at) <= bis)) return [...laeufe.values()];
    bisAeltestenGelesenen = `&created=${encodeURIComponent(`<=${seite.at(-1).created_at}`)}`;
  }
}

async function stabilKandidat(github, issue) {
  const [kommentare, ereignisse] = await Promise.all([github.alleSeiten(`/issues/${issue.number}/comments`), github.alleSeiten(`/issues/${issue.number}/events`)]);
  return { nummer: issue.number, vorfall: letzterVorfall({ issue, kommentare, ereignisse }) };
}

export async function stabileWacklerSchliessen(github, umgebung = env) {
  const offene = await github.alleSeiten(`/issues?state=open&labels=${WACKELIG}`);
  const anwaerter = offene.filter((issue) => istBotWackelIssue(issue) && !PR_JOBTITEL.test(issue.title));
  if (anwaerter.length === 0) return;
  const kandidaten = await Promise.all(anwaerter.map((issue) => stabilKandidat(github, issue)));
  const laeufe = await masterLaeufe(github, Math.min(...kandidaten.map(({ vorfall }) => vorfall)), umgebung);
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
    for (const job of jobs.filter(({ conclusion, name }) => conclusion === ROT && kurzerJobName(name) !== SAMMEL_JOB)) logs[job.id] = await github.log(job.id);
  }
  const laufLink = `${umgebung.GITHUB_SERVER_URL}/${umgebung.GITHUB_REPOSITORY}/actions/runs/${umgebung.GITHUB_RUN_ID}/attempts/${umgebung.GITHUB_RUN_ATTEMPT}`;
  const titel = wacklerJeTitel(versuche, logs).map(({ title }) => title);
  if (titel.length === 0) return;
  const offeneIssues = await offeneWackler(github);
  const geschlosseneIssues = await geschlosseneWackler(github, titel);
  const aktionen = wacklerAuswerten({ versuche, logs, offeneIssues, geschlosseneIssues, laufLink });
  for (const { anlegen, kommentieren, wiedereroeffnen } of aktionen) {
    if (anlegen !== undefined) await github.senden("/issues", "POST", anlegen);
    if (wiedereroeffnen !== undefined) await github.senden(`/issues/${wiedereroeffnen.nummer}`, "PATCH", { state: "open" });
    const kommentar = kommentieren ?? wiedereroeffnen;
    if (kommentar !== undefined) await github.senden(`/issues/${kommentar.nummer}/comments`, "POST", { body: kommentar.body });
  }
}

const NACH_MERGE_TITEL = "Mutation nach dem Merge: #";
const NACH_MERGE_LABELS = ["bereich:tests"];
const START_LABEL = "archon";
const URSPRUNG_IM_TEXT = /^Refs #(\d+)/m;
const ZAEHL_JOB = "Mutanten zählen";
const TEIL_JOB = /^Mutation \d+\/\d+$/;
const ZAEHLEN_OHNE_BEFUND = new Set(["success", "skipped"]);
const NUR_NULLEN = /^0+$/;
const LOG_FEHLT = /HTTP 404$/;
const COMMITS_PRO_SEITE = 100;
const AUFTRAG_AUSFALL = "Auftrag: Finde im Lauf, warum hier kein Ergebnis vorliegt, beseitige die Ursache und schließe das Issue.";
const AUFTRAG_VERHALTEN = `Diese Fehler hat das Werkzeug absichtlich eingebaut, und kein gelaufener Test wurde rot. Das ist ein Hinweis auf eine mögliche Lücke. Gesucht ist das Verhalten, das ungeschützt ist, nicht ein Test je Zeile.

Beantworte für jede Stelle der Reihe nach:

1. Trage den Fehler von Hand ein und lass den Test laufen, der dieses Verhalten prüfen soll. Wird er rot, ist die Stelle abgedeckt.
2. Bemerkt ein Kunde, ein Angerufener, der Betreiber oder ein anderes System den Unterschied, in einem Zustand, den es im Betrieb gibt? Wenn nein: Entferne überflüssigen Code, oder begründe am Code in einem Satz, warum der Fehler harmlos ist.
3. Ist klar, welches Verhalten richtig ist? Wenn nein: Frag nach, statt den heutigen Stand festzuschreiben.
4. Sonst schütze das gewollte Verhalten mit einem Test nach den Testregeln in CLAUDE.md. Schärfe lieber einen vorhandenen. Mit dem Fehler ist er rot, ohne ihn grün.

Halte das Ergebnis je Stelle fest und schließe das Issue.`;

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

async function letzterPrLauf(github, kopf, umgebung) {
  const { workflow_runs: laeufe } = await github.lesen(`/actions/workflows/${ciDatei(umgebung)}/runs?head_sha=${kopf}&event=pull_request&per_page=${LAEUFE_PRO_SEITE}`);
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

async function jobBefunde(github, job) {
  if (job.name === ZAEHL_JOB) return ZAEHLEN_OHNE_BEFUND.has(job.conclusion) ? [] : [ohneErgebnis(job)];
  const zeilen = (await logOderLeer(github, job.id)).split("\n").map(bereinigteZeile);
  const kopf = zeilen.findLastIndex((zeile) => zeile.startsWith(`### ${job.name} `));
  const nichtGetoetet = kopf < 0 ? [] : datenAusZeilen(zeilen.slice(kopf));
  if (nichtGetoetet.length === 0) return job.conclusion === "success" ? [] : [ohneErgebnis(job)];
  const fehler = nichtGetoetet.filter(({ ergebnis }) => ergebnis !== OHNE_ERGEBNIS);
  const abgestuerzt = nichtGetoetet.length - fehler.length;
  return [...fehler.map((eintrag) => ({ fehler: eintrag })), ...(abgestuerzt > 0 ? [{ ausfall: `- ${job.name}: ${abgestuerzt} Fehler ${OHNE_ERGEBNIS}` }] : [])];
}

function alsCode(text) {
  const folgen = text.match(/`+/g);
  if (folgen === null) return `\`${text}\``;
  const einfassung = "`".repeat(Math.max(...folgen.map(({ length }) => length)) + 1);
  return `${einfassung} ${text} ${einfassung}`;
}

function aenderungText({ original, ersatz, ergebnis }) {
  return `${alsCode(original)} → ${alsCode(ersatz)} (${ergebnis})`;
}

function jeStelle(fehler) {
  return [...Map.groupBy(fehler, ({ stelle }) => stelle)].toSorted(([erste], [zweite]) => erste.localeCompare(zweite, "de", { numeric: true }));
}

function ersterSatz(pr, stellen) {
  if (stellen.length === 0) return `Kurz: Die Mutationsprüfung von #${pr.number} ist ganz oder teilweise ausgefallen.`;
  const anzahl = stellen.filter(([, aenderungen]) => aenderungen.some(({ unbemerkt }) => unbemerkt)).length;
  return `Kurz: In den geänderten Zeilen von #${pr.number} blieben an ${anzahl} ${anzahl === 1 ? "Stelle" : "Stellen"} absichtlich eingebaute Fehler unbemerkt, kein gelaufener Test wurde rot.`;
}

function nachMergeText(pr, lauf, { fehler, ausfaelle }) {
  const stellen = jeStelle(fehler);
  return [
    ersterSatz(pr, stellen),
    "",
    `PR: ${pr.html_url}`,
    `Mutationslauf auf dem letzten Stand: ${lauf.html_url}`,
    "",
    ...(stellen.length > 0 ? [...stellen.map(([stelle, aenderungen]) => `- ${alsCode(stelle)}: ${aenderungen.map(aenderungText).join("; ")}`), ""] : []),
    ...(ausfaelle.length > 0 ? [...ausfaelle, ""] : []),
    stellen.length > 0 ? AUFTRAG_VERHALTEN : AUFTRAG_AUSFALL,
  ].join("\n");
}

export function ursprungsNummer(prText) {
  const nummer = URSPRUNG_IM_TEXT.exec(prText ?? "")?.[1];
  return nummer === undefined ? undefined : Number(nummer);
}

function istFolgeIssue({ title, user }) {
  return user?.login === BOT_AUTOR && title.startsWith(NACH_MERGE_TITEL);
}

export function wartetAuf({ nummer, ursprung, blockierte }) {
  const fruehere = blockierte.filter((issue) => istFolgeIssue(issue) && issue.number < nummer);
  return [ursprung, ...fruehere].filter(({ state }) => state === "open");
}

async function abhaengigkeitenEintragen(github, nummer, ursprungNummer) {
  const ursprung = await github.lesen(`/issues/${ursprungNummer}`);
  const blockierte = await github.alleSeiten(`/issues/${ursprungNummer}/dependencies/blocking`);
  const eingetragen = new Set((await github.alleSeiten(`/issues/${nummer}/dependencies/blocked_by`)).map(({ id }) => id));
  const fehlende = wartetAuf({ nummer, ursprung, blockierte }).filter(({ id }) => !eingetragen.has(id));
  for (const { id } of fehlende) await github.senden(`/issues/${nummer}/dependencies/blocked_by`, "POST", { issue_id: id });
}

async function startbereitMachen(github, nummer, prText) {
  const ursprung = ursprungsNummer(prText);
  if (ursprung !== undefined) await abhaengigkeitenEintragen(github, nummer, ursprung);
  await github.senden(`/issues/${nummer}/labels`, "POST", { labels: [START_LABEL] });
}

async function warSchonStartbereit(github, nummer) {
  const ereignisse = await github.alleSeiten(`/issues/${nummer}/events`);
  return ereignisse.some(({ event, label }) => event === "labeled" && label.name === START_LABEL);
}

async function aeltestesIssue(github, title) {
  const issues = await github.alleSeiten(`/issues?state=all&creator=${encodeURIComponent(BOT_AUTOR)}`);
  return issues.filter((issue) => issue.pull_request === undefined && issue.title === title).toSorted((erstes, zweites) => erstes.number - zweites.number)[0];
}

async function issueEinmalAnlegen(github, { title, body, prText }) {
  const vorhanden = await aeltestesIssue(github, title);
  if (vorhanden !== undefined) {
    if (vorhanden.state === "open" && !(await warSchonStartbereit(github, vorhanden.number))) await startbereitMachen(github, vorhanden.number, prText);
    return;
  }
  const { number } = await github.senden("/issues", "POST", { title, labels: NACH_MERGE_LABELS, body });
  const aeltestes = await aeltestesIssue(github, title);
  if (aeltestes !== undefined && aeltestes.number < number) {
    await github.senden(`/issues/${number}/comments`, "POST", { body: `Doppelt zu #${aeltestes.number}` });
    await github.senden(`/issues/${number}`, "PATCH", { state: "closed", state_reason: "not_planned" });
    return;
  }
  await startbereitMachen(github, number, prText);
}

async function prNachMergeAuswerten(github, umgebung, pr) {
  const imPrLauf = umgebung.GITHUB_EVENT_NAME === "pull_request";
  const lauf = await letzterPrLauf(github, pr.head.sha, umgebung);
  if (lauf === undefined || (imPrLauf && String(lauf.id) !== umgebung.GITHUB_RUN_ID)) return;
  const { jobs } = await github.lesen(`/actions/runs/${lauf.id}/jobs?per_page=100&filter=latest`);
  const mutationsJobs = jobs.filter(({ name }) => name === ZAEHL_JOB || TEIL_JOB.test(name));
  if (!imPrLauf && mutationsJobs.some(({ status }) => status !== "completed")) return;
  const befunde = (await Promise.all(mutationsJobs.map((job) => jobBefunde(github, job)))).flat();
  const fehler = befunde.flatMap((befund) => befund.fehler ?? []);
  const ausfaelle = befunde.flatMap(({ ausfall }) => ausfall ?? []);
  const unbemerkt = fehler.some((eintrag) => eintrag.unbemerkt);
  if (!unbemerkt && ausfaelle.length === 0) return;
  await issueEinmalAnlegen(github, {
    title: `${NACH_MERGE_TITEL}${pr.number}`,
    body: nachMergeText(pr, lauf, { fehler: unbemerkt ? fehler : [], ausfaelle }),
    prText: pr.body,
  });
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
  console.error("Modus fehlt: --mutation-nach-merge, --wackler oder --stabil");
  process.exitCode = EXIT_ROT;
}

if (realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
