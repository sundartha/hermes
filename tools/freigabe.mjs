import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { REVIEW_FREIGEBER, alleSeiten, api, ereignis, fremdeApi, geaenderteDateien, gepruefteAdvisories, inhaltAn, queueEintraege } from "./github.mjs";
import { NODE_JA_TEXT, NODE_LABEL, NOT_AUS_ABFRAGE, PAUSE_LABEL, nodeListeLesen, nodeLtsSeit, prueferEingabeBauen, updateArtBestimmen } from "./mutation-laeufe.mjs";

const BAU_AGENT = "sundartha-agent[bot]";
const PRODUKTCODE = "src/";
const FREIGEGEBEN = "APPROVED";
const KURZ = 7;
export const SYSTEM_BRANCH = /^(?:system|dependabot)\//;
export const PRUEFREGELN = [
  /^tools\/(?:bereiche|bausteine)\.json$/,
  /^tools\/(?:basis|eslint-rules)\//,
  /^tools\/(?:freigabe|github)\.mjs$/,
  /^eslint\.config\./,
  /^eslint-suppressions[^/]*\.json$/,
  /^\.dependency-cruiser\.cjs$/,
  /^gitleaks\.toml$/,
  /^(?:\.github|\.claude)\//,
  /^CLAUDE\.md$/,
];
export const KERN_DATEIEN = ["tools/freigabe.mjs", ".github/workflows/freigabe.yml", "tools/github.mjs"];
const FREIGABE_WERKZEUG = "tools/freigabe.mjs";
const ALTE_FASSUNG_ZEILE = "export function schrankeBefunde(";
const EXIT_ROT = 1;
const MODULPFAD = "node_modules/";
const UPDATE_BRANCH = "dependabot/";
const MIGRATION_KOPF = "## Migrationsprüfung";
const ABSCHNITT_ENDE = "## ";
const PAKET_KOPF = "### ";
const PFLICHTFELDER = ["Quelle", "Auszug", "Nutzung"];
const PLATZHALTER = "HIER_AUSFUELLEN";
const NODE_ZEILE = /\bnode-version:[ \t]*["']?(\d[\w.-]*)/g;
const NODE_STANDARD = /^([ \t]+)node-version:[ \t]*\r?\n(?:\1[ \t]+\S[^\r\n]*\r?\n)*\1[ \t]+default:[ \t]*["']?(\d[\w.-]*)/gm;
const USES_ZEILE = /\buses:[ \t]*["']?([^\s"'@]+)@([^\s"'#]+)/g;
const WARTE_KURZ_TAGE = 7;
const WARTE_LANG_TAGE = 14;
const NPM_WARTE_TAGE = new Map([["patch", WARTE_KURZ_TAGE], ["minor", WARTE_KURZ_TAGE], ["major", WARTE_LANG_TAGE]]);
const ACTIONS_WARTE_TAGE = WARTE_LANG_TAGE;
const NODE_ART = "node-hauptversion";
const NODE_WARTE_TAGE = 14;
const ANTONIO = "Antonio20045";
const TAG_MS = 86_400_000;
const NPM_REGISTRY = "https://registry.npmjs.org";
const NPM_FRIST_MS = 30_000;
const FREMD_SEITE = 100;
const VORAUS_STATUS = new Set(["ahead", "identical"]);
const PAKET_DATEI = /(?:^|\/)package(?:-lock)?\.json$/;
const PAKET_JSON = /(?:^|\/)package\.json$/;
const COMMIT_SHA = /^[0-9a-f]{40}$/;
const NODE_UNTERGRENZE = /^[^<]*\d/;
const NPM = "npm";

function letzteUrteile(reviews) {
  const jeAutor = new Map();
  for (const review of reviews) {
    if (REVIEW_FREIGEBER.includes(review.user?.login) && review.state !== "COMMENTED") jeAutor.set(review.user.login, review);
  }
  return [...jeAutor.values()];
}

export function herkunftBefunde(pull, dateien) {
  const aendertSrc = dateien.some(({ pfad }) => pfad.startsWith(PRODUKTCODE));
  if (!aendertSrc || pull.user?.login === BAU_AGENT) return [];
  return [`Code unter ${PRODUKTCODE} kommt nur vom Bau-Agenten (${BAU_AGENT}); dieser PR ist von ${pull.user?.login}.`];
}

function alsJson(text) {
  return text === undefined ? undefined : JSON.parse(text);
}

function freigabenAufKopf(pull, reviews) {
  return letzteUrteile(reviews).filter(({ state, commit_id: stand }) => state === FREIGEGEBEN && stand === pull.head.sha);
}

function approvesAufKopf(pull, reviews) {
  const jeAutor = new Map();
  for (const review of reviews) {
    const login = review.user?.login;
    if (!REVIEW_FREIGEBER.includes(login) || review.state === "COMMENTED") continue;
    if (review.state === FREIGEGEBEN && review.commit_id === pull.head.sha) jeAutor.set(login, [...(jeAutor.get(login) ?? []), review]);
    else jeAutor.delete(login);
  }
  return [...jeAutor.values()].flat();
}

export function freigabeBefunde(pull, reviews, dateien) {
  const kopf = pull.head.sha;
  const ergebnis = herkunftBefunde(pull, dateien);
  const freigaben = freigabenAufKopf(pull, reviews);
  if (freigaben.length === 0) {
    ergebnis.push(`Es fehlt das KI-Urteil: ein Approve von ${REVIEW_FREIGEBER.join(" oder ")} auf dem Stand ${kopf.slice(0, KURZ)}.`);
  } else {
    console.log(`Freigegeben von ${freigaben.map(({ user }) => user.login).join(" und ")} auf ${kopf.slice(0, KURZ)}.`);
  }
  return ergebnis;
}

function aenderungen(vorher, nachher) {
  return [...nachher].filter(([schluessel, neu]) => vorher.has(schluessel) && vorher.get(schluessel) !== neu).map(([schluessel, neu]) => ({ schluessel, alt: vorher.get(schluessel), neu }));
}

function lockVersionen(inhalt) {
  const eintraege = Object.entries(alsJson(inhalt)?.packages ?? {}).filter(([pfad]) => pfad.includes(MODULPFAD));
  return new Map(eintraege.map(([pfad, { version }]) => [pfad, version]));
}

function lockAenderungen(vorher, nachher) {
  const [alt, neu] = [lockVersionen(vorher), lockVersionen(nachher)];
  const pakete = aenderungen(alt, neu).map(({ schluessel, alt, neu }) => ({ name: schluessel.slice(schluessel.lastIndexOf(MODULPFAD) + MODULPFAD.length), alt, neu, oekosystem: "npm" }));
  return { pakete, node: [], neue: [...neu.keys()].filter((pfad) => !alt.has(pfad)).length };
}

function nodeAenderung(alt, neu) {
  return alt !== "" && neu !== "" && alt !== neu ? [{ alt, neu }] : [];
}

function enginesNode(inhalt) {
  return String(alsJson(inhalt)?.engines?.node ?? "");
}

function enginesAenderung(vorher, nachher) {
  return { pakete: [], node: nodeAenderung(enginesNode(vorher), enginesNode(nachher)) };
}

function nvmrcAenderung(vorher, nachher, laufzeit) {
  const [alt, neu] = [String(vorher ?? "").trim(), String(nachher ?? "").trim()];
  if (alt === "" && neu !== "" && hauptVon(neu) !== laufzeit) return { pakete: [], node: [{ alt: laufzeit ?? "", neu }] };
  return { pakete: [], node: nodeAenderung(alt, neu) };
}

function einmaligSortiert(werte) {
  return [...new Set(werte)].toSorted().join(" ");
}

function workflowNode(inhalt) {
  const text = String(inhalt ?? "");
  const direkt = [...text.matchAll(NODE_ZEILE)].map(([, wert]) => wert);
  const standard = [...text.matchAll(NODE_STANDARD)].map(([, , wert]) => wert);
  return einmaligSortiert([...direkt, ...standard]);
}

function actionStaende(inhalt) {
  const staende = new Map();
  for (const [, name, stand] of String(inhalt ?? "").matchAll(USES_ZEILE)) staende.set(name, [...(staende.get(name) ?? []), stand]);
  return new Map([...staende].map(([name, liste]) => [name, einmaligSortiert(liste)]));
}

function workflowAenderungen(vorher, nachher) {
  const pakete = aenderungen(actionStaende(vorher), actionStaende(nachher)).map(({ schluessel, alt, neu }) => ({ name: schluessel, alt, neu, oekosystem: "actions" }));
  return { pakete, node: nodeAenderung(workflowNode(vorher), workflowNode(nachher)) };
}

const STRICH = "- ";
const KOLON = ": ";
const BLOCK_ANZEIGER = "|>";
const ANKER_ZEICHEN = "&*!";
const ANFUEHRUNG = "\"'";
const FLUSS_ANFANG = "[{,";
const ZIFFERN = "0123456789";
const ID_ZEICHEN = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-";
const NODE_SCHLUESSEL = "node-version:";
const NODE_WORT = "node-version";
const OBEN = "oben";
const AKTION_PFAD = ".github/actions/node-npm-ci/action.yml";
const AKTION_USES = "./.github/actions/node-npm-ci";
const SETUP_NODE = "actions/setup-node@";
const RENDER_SCHLUESSEL = "- key: NODE_VERSION";
const UNBEKANNT_STELLE = "unbekannt";

const WORKFLOW_PFAD = /^\.github\/(?:workflows|actions)\/.+\.ya?ml$/;
const NVMRC_DATEI = ".nvmrc";

const VERSIONSQUELLEN = [
  [/(?:^|\/)package-lock\.json$/, lockAenderungen],
  [/(?:^|\/)package\.json$/, enginesAenderung],
  [/(?:^|\/)\.(?:nvmrc|node-version)$/, nvmrcAenderung],
  [/^render\.yaml$/, renderAenderung],
  [WORKFLOW_PFAD, workflowAenderungen],
];

function ohneStrich(text) {
  let rest = text;
  while (rest.startsWith(STRICH)) rest = rest.slice(STRICH.length).trimStart();
  return rest;
}

function wertVon(rest) {
  if (rest.startsWith("[") || rest.startsWith("{")) return rest;
  const stelle = rest.indexOf(KOLON);
  if (stelle >= 0) return rest.slice(stelle + KOLON.length).trim();
  return rest.endsWith(":") ? "" : rest;
}

function beginntMit(wert, zeichen) {
  return wert !== "" && zeichen.includes(wert[0]);
}

function bleibtOffen(wert) {
  return beginntMit(wert, ANFUEHRUNG) && !(wert.length > 1 && wert.endsWith(wert[0]));
}

function sperrtFolgezeilen(rest, wert) {
  return rest.startsWith("run:") || beginntMit(wert, BLOCK_ANZEIGER) || bleibtOffen(wert);
}

function haengtAn(letzte, einzug) {
  return letzte !== undefined && letzte.hatWert && einzug > letzte.schluessel;
}

function lesbareZeilen(text) {
  const zeilen = [];
  let sperre = -1;
  for (const roh of String(text ?? "").split("\n")) {
    const inhalt = roh.trim();
    const einzug = roh.trimEnd().length - inhalt.length;
    if (inhalt === "" || inhalt.startsWith("#")) continue;
    if (sperre >= 0 && einzug > sperre) continue;
    sperre = -1;
    if (haengtAn(zeilen.at(-1), einzug)) {
      zeilen.at(-1).text += ` ${inhalt}`;
      continue;
    }
    const rest = ohneStrich(inhalt);
    const wert = wertVon(rest);
    const schluessel = einzug + inhalt.length - rest.length;
    if (sperrtFolgezeilen(rest, wert)) sperre = schluessel;
    if (!rest.startsWith("run:")) zeilen.push({ einzug, text: inhalt, schluessel, hatWert: wert !== "" });
  }
  return zeilen;
}

function uebersprungen(text, anfang) {
  return text.indexOf(text[anfang], anfang + 1);
}

function wertAnfang(text, stelle) {
  const zeichen = text[stelle];
  return FLUSS_ANFANG.includes(zeichen) || (zeichen === ":" && text[stelle + 1] === " ");
}

function flussUnsicher(text) {
  let anfang = true;
  let stelle = 0;
  while (stelle < text.length) {
    const zeichen = text[stelle];
    if (anfang && ANKER_ZEICHEN.includes(zeichen)) return true;
    const quote = anfang && ANFUEHRUNG.includes(zeichen);
    if (quote && uebersprungen(text, stelle) < 0) return true;
    stelle = quote ? uebersprungen(text, stelle) + 1 : stelle + 1;
    anfang = zeichen === " " ? anfang : !quote && wertAnfang(text, stelle - 1);
  }
  return false;
}

function flussOffen(wert) {
  const schluss = wert.startsWith("[") ? "]" : "}";
  return beginntMit(wert, "[{") && (!wert.endsWith(schluss) || flussUnsicher(wert));
}

function zeileUnsicher({ einzug, text }, index) {
  const rest = ohneStrich(text);
  const wert = wertVon(rest);
  const neuesDokument = index > 0 && einzug === 0 && text.startsWith("---");
  return neuesDokument || rest.startsWith("<<:") || beginntMit(wert, ANKER_ZEICHEN) || flussOffen(wert);
}

function istId(text) {
  const name = text.slice(0, -1);
  return text.endsWith(":") && name !== "" && [...name].every((zeichen) => ID_ZEICHEN.includes(zeichen));
}

function jobGruppen(zeilen) {
  const start = zeilen.findIndex(({ einzug, text }) => einzug === 0 && text === "jobs:");
  if (start < 0) return null;
  const ende = zeilen.findIndex((zeile, index) => index > start && zeile.einzug === 0);
  const bis = ende < 0 ? zeilen.length : ende;
  const kinder = zeilen.slice(start + 1, bis);
  if (kinder.length === 0) return null;
  const gruppen = new Map([[OBEN, [...zeilen.slice(0, start), ...zeilen.slice(bis)]]]);
  let aktuell;
  for (const zeile of kinder) {
    if (zeile.einzug <= kinder[0].einzug) {
      if (zeile.einzug < kinder[0].einzug || !istId(zeile.text) || gruppen.has(zeile.text)) return null;
      aktuell = [];
      gruppen.set(zeile.text, aktuell);
    }
    aktuell.push(zeile);
  }
  return gruppen;
}

function tieferNach(zeilen, index) {
  const tiefer = [];
  for (const zeile of zeilen.slice(index + 1)) {
    if (zeile.einzug <= zeilen[index].einzug) break;
    tiefer.push(zeile);
  }
  return tiefer;
}

function entquoten(roh) {
  const wert = roh.trim();
  return beginntMit(wert, ANFUEHRUNG) ? wert.slice(1) : wert;
}

function fuehrendeZahl(text) {
  if (!beginntMit(text, ZIFFERN)) return "";
  let ende = 0;
  while (ende < text.length && (ZIFFERN.includes(text[ende]) || text[ende] === ".")) ende += 1;
  return text.slice(0, ende);
}

function versionStelle(roh) {
  const zahl = fuehrendeZahl(entquoten(roh));
  return zahl === "" ? `${UNBEKANNT_STELLE}:${roh}` : zahl;
}

function vorgabeNach(zeilen, index) {
  const vorgabe = tieferNach(zeilen, index).find(({ text }) => text.startsWith("default:"));
  return vorgabe === undefined ? undefined : versionStelle(wertVon(vorgabe.text));
}

function vorgabeVon(text) {
  const zeilen = lesbareZeilen(text);
  const start = zeilen.findIndex((zeile) => zeile.einzug > 0 && ohneStrich(zeile.text) === NODE_SCHLUESSEL);
  return start < 0 ? undefined : vorgabeNach(zeilen, start);
}

function schluesselStellen(zeilen, index, wert) {
  if (wert === "") return [vorgabeNach(zeilen, index) ?? `${UNBEKANNT_STELLE}:leer`];
  if (wert.startsWith("[") && wert.endsWith("]")) return wert.slice(1, -1).split(",").map(versionStelle);
  return [versionStelle(wert)];
}

function schrittBlock(zeilen, index) {
  const dahinter = zeilen.slice(0, index + 1).findLastIndex((zeile) => zeile.text.startsWith(STRICH) && zeile.einzug <= zeilen[index].einzug);
  const start = dahinter < 0 ? index : dahinter;
  const ende = zeilen.findIndex((zeile, nr) => nr > start && zeile.einzug <= zeilen[start].einzug);
  return zeilen.slice(start, ende < 0 ? zeilen.length : ende);
}

function usesStellen(zeilen, index, { wert, vorgabe }) {
  const [ziel] = wert.split(" ");
  const istAktion = ziel === AKTION_USES;
  if (ziel.startsWith("./") && !istAktion) return [`${UNBEKANNT_STELLE}:uses:${ziel}`];
  if (!istAktion && !ziel.startsWith(SETUP_NODE)) return [];
  if (schrittBlock(zeilen, index).some(({ text }) => text.includes(NODE_WORT))) return [];
  return [istAktion ? vorgabe : `${UNBEKANNT_STELLE}:setup-node`];
}

function zeilenStellen(zeilen, index, vorgabe) {
  const { text } = zeilen[index];
  const rest = ohneStrich(text);
  const wert = wertVon(rest);
  if (rest.startsWith(NODE_SCHLUESSEL)) return schluesselStellen(zeilen, index, wert);
  if (text.includes(NODE_WORT)) return [`${UNBEKANNT_STELLE}:${text}`];
  if (rest.startsWith("container:") || rest.startsWith("image:")) return wert === "" ? [] : [`${UNBEKANNT_STELLE}:${wert}`];
  return rest.startsWith("uses:") ? usesStellen(zeilen, index, { wert, vorgabe }) : [];
}

function stellenVon(zeilen, vorgabe) {
  return zeilen.flatMap((zeile, index) => zeilenStellen(zeilen, index, vorgabe));
}

function dateiSeite(text, { pfad, vorgabe }) {
  const zeilen = lesbareZeilen(text);
  const inhalt = zeilen.map((zeile) => `${zeile.einzug}:${zeile.text}`).join("\n");
  if (zeilen.length === 0) return { gesamt: false, inhalt, karte: new Map() };
  const gruppen = pfad.startsWith(".github/actions/") ? new Map([[OBEN, zeilen]]) : jobGruppen(zeilen);
  const gesamt = gruppen === null || zeilen.some(zeileUnsicher);
  const karte = gesamt ? new Map() : new Map([...gruppen].map(([name, teil]) => [`${pfad}#${name}`, stellenVon(teil, vorgabe)]));
  return { gesamt, inhalt, karte };
}

function hauptDavon(stelle) {
  return stelle.split(".")[0];
}

function hatLaufzeit(stellen, laufzeit) {
  return stellen.some((stelle) => hauptDavon(stelle) === laufzeit);
}

function andereHaupt(stellen, laufzeit) {
  return stellen.filter((stelle) => hauptDavon(stelle) !== laufzeit);
}

function signatur(stellen) {
  return stellen.toSorted().join("\n");
}

function istAktionsDatei(name) {
  return name.startsWith(".github/actions/");
}

function istVersionsZahl(stelle) {
  return beginntMit(stelle, ZIFFERN);
}

function unlesbarSignatur(stellen) {
  return signatur([...new Set(stellen.filter((stelle) => !istVersionsZahl(stelle)))]);
}

function neueJobStellen(alt, neu) {
  const weg = new Set([...alt].filter(([name]) => !neu.has(name)).map(([, stellen]) => unlesbarSignatur(stellen)));
  const dazu = [...neu].filter(([name]) => !alt.has(name)).map(([, stellen]) => stellen);
  return dazu.map((stellen) => (weg.has(unlesbarSignatur(stellen)) ? stellen.filter(istVersionsZahl) : stellen));
}

function tragendeStellen(alt, neu, laufzeit) {
  const gleicherJob = [...alt].filter(([name, stellen]) => neu.has(name) && (hatLaufzeit(stellen, laufzeit) || istAktionsDatei(name)) && signatur(stellen) !== signatur(neu.get(name)));
  const verloren = [...alt].some(([name, stellen]) => hatLaufzeit(stellen, laufzeit) && !hatLaufzeit(neu.get(name) ?? [], laufzeit));
  const neueJobs = verloren ? neueJobStellen(alt, neu) : [];
  return [...gleicherJob.map(([name]) => neu.get(name)), ...neueJobs].flatMap((stellen) => andereHaupt(stellen, laufzeit));
}

function laufzeitStaende(karte, laufzeit) {
  return einmaligSortiert([...karte.values()].flat().filter((stelle) => hatLaufzeit([stelle], laufzeit)));
}

function innerhalbLaufzeit(alt, neu, laufzeit) {
  const [vorher, nachher] = [laufzeitStaende(alt, laufzeit), laufzeitStaende(neu, laufzeit)];
  const gleichViele = vorher.split(" ").length === nachher.split(" ").length;
  return vorher !== "" && nachher !== "" && vorher !== nachher && gleichViele ? [{ alt: vorher, neu: nachher }] : [];
}

function workflowLaufzeit({ pfade, basis, kopf, lesen, laufzeit }) {
  const vorgaben = [basis, kopf].map((stand) => vorgabeVon(lesen(stand, AKTION_PFAD)) ?? laufzeit);
  const [alt, neu] = [new Map(), new Map()];
  let unsicherGeaendert = false;
  for (const pfad of pfade) {
    const seiten = [basis, kopf].map((stand, nr) => dateiSeite(lesen(stand, pfad), { pfad, vorgabe: vorgaben[nr] }));
    if (seiten.some(({ gesamt }) => gesamt)) unsicherGeaendert ||= seiten[0].inhalt !== seiten[1].inhalt;
    else {
      for (const [name, stellen] of seiten[0].karte) alt.set(name, stellen);
      for (const [name, stellen] of seiten[1].karte) neu.set(name, stellen);
    }
  }
  const tragende = tragendeStellen(alt, neu, laufzeit);
  const zahlen = einmaligSortiert(tragende.filter((stelle) => beginntMit(stelle, ZIFFERN)).map(hauptDavon));
  const wechsel = unsicherGeaendert || tragende.length > 0 ? [{ alt: laufzeit, neu: zahlen || UNBEKANNT_STELLE }] : [];
  return [...wechsel, ...innerhalbLaufzeit(alt, neu, laufzeit)];
}

function hauptVon(text) {
  const rein = String(text ?? "").trim();
  return fuehrendeZahl(rein.startsWith("v") ? rein.slice(1) : rein).split(".")[0];
}

function laufzeitHaupt(nvmrc) {
  return hauptVon(nvmrc) || undefined;
}

function renderStand(text) {
  const zeilen = lesbareZeilen(text);
  const start = zeilen.findIndex((zeile) => zeile.text === RENDER_SCHLUESSEL);
  if (start < 0) return undefined;
  const wert = tieferNach(zeilen, start).find((zeile) => zeile.text.startsWith("value:"));
  const stelle = wert === undefined ? UNBEKANNT_STELLE : versionStelle(wertVon(wert.text));
  return stelle.startsWith(UNBEKANNT_STELLE) ? UNBEKANNT_STELLE : stelle;
}

function renderAenderung(vorher, nachher, laufzeit) {
  const [alt, neu] = [renderStand(vorher), renderStand(nachher)];
  const passt = (stand) => stand === undefined || (laufzeit !== undefined && hauptVon(stand) === laufzeit);
  if (alt === neu || (passt(alt) && passt(neu))) return { pakete: [], node: [] };
  return { pakete: [], node: [{ alt: alt ?? laufzeit ?? "", neu: neu ?? laufzeit ?? UNBEKANNT_STELLE }] };
}

function einmalig(liste) {
  return [...new Map(liste.map((eintrag) => [JSON.stringify(eintrag), eintrag])).values()];
}

const UNBEKANNT_ART = "unbekannt";

function updateRoh({ branch, titel, dateien, basis, kopf, lesen }) {
  const laufzeit = laufzeitHaupt(lesen(basis, NVMRC_DATEI));
  const teile = dateien.flatMap(({ pfad }) => {
    const quelle = VERSIONSQUELLEN.find(([muster]) => muster.test(pfad));
    if (!quelle) return [];
    const teil = quelle[1](lesen(basis, pfad), lesen(kopf, pfad), laufzeit);
    return laufzeit !== undefined && WORKFLOW_PFAD.test(pfad) ? [{ ...teil, node: [] }] : [teil];
  });
  const pfade = dateien.map(({ pfad }) => pfad).filter((pfad) => WORKFLOW_PFAD.test(pfad));
  const imLauf = laufzeit === undefined ? [] : workflowLaufzeit({ pfade, basis, kopf, lesen, laufzeit });
  const pakete = einmalig(teile.flatMap(({ pakete }) => pakete)).filter((paket) => updateArtBestimmen({ pakete: [paket] }) !== UNBEKANNT_ART);
  const node = einmalig([...teile.flatMap(({ node }) => node), ...imLauf]).filter((aenderung) => updateArtBestimmen({ node: [aenderung] }) !== UNBEKANNT_ART);
  return { branch, titel, pakete, node, neue: teile.reduce((summe, { neue = 0 }) => summe + neue, 0) };
}

function istUpdate({ pakete, node, branch }) {
  return pakete.length > 0 || node.length > 0 || String(branch ?? "").startsWith(UPDATE_BRANCH);
}

function migrationsZeilen(text) {
  const zeilen = String(text ?? "").split(/\r?\n/);
  const start = zeilen.indexOf(MIGRATION_KOPF);
  if (start < 0) return [];
  const rest = zeilen.slice(start + 1);
  const ende = rest.findIndex((zeile) => zeile.startsWith(ABSCHNITT_ENDE));
  return ende < 0 ? rest : rest.slice(0, ende);
}

function wertGefuellt(wert) {
  return wert !== "" && !wert.includes(PLATZHALTER);
}

function feldGefuellt(zeilen, feld) {
  const anfang = `${feld}:`;
  return zeilen.some((zeile) => zeile.startsWith(anfang) && wertGefuellt(zeile.slice(anfang.length).trim()));
}

function migrationsAuszuege(text) {
  const abschnitte = new Map();
  let name;
  for (const zeile of migrationsZeilen(text)) {
    if (zeile.startsWith(PAKET_KOPF)) {
      name = zeile.slice(PAKET_KOPF.length).trim();
      abschnitte.set(name, []);
    } else if (name !== undefined) abschnitte.get(name).push(zeile);
  }
  const vollstaendig = [...abschnitte].filter(([, zeilen]) => PFLICHTFELDER.every((feld) => feldGefuellt(zeilen, feld)));
  return Object.fromEntries(vollstaendig.map(([paket, zeilen]) => [paket, zeilen.join("\n")]));
}

function namenListe(namen) {
  return [...new Set(namen)].join(", ");
}

export function updateBefunde({ pull, reviews, dateien, basis, kopf, lesen = inhaltAn }) {
  const roh = updateRoh({ branch: pull.head.ref, titel: pull.title, dateien, basis, kopf, lesen });
  if (!istUpdate(roh)) return [];
  const mitUrteil = approvesAufKopf(pull, reviews).map(({ body }) => prueferEingabeBauen({ ...roh, changelogs: migrationsAuszuege(body) }));
  const [beste] = [prueferEingabeBauen(roh), ...mitUrteil].toSorted((links, rechts) => links.fehlend.length - rechts.fehlend.length);
  if (beste.passErlaubt) return [];
  const namen = namenListe(beste.fehlend) || "alle Pakete, die Art ist nicht bestimmbar";
  return [`Update-PR (Art ${beste.art}): kein PASS ohne Migrationsprüfung. Im Approve auf dem aktuellen Stand fehlt unter „${MIGRATION_KOPF}“ der vollständige Abschnitt für: ${namen}.`];
}

function kernPfade(dateien) {
  return dateien.map(({ pfad }) => pfad).filter((pfad) => KERN_DATEIEN.includes(pfad));
}

export function kernHinweis(pfad) {
  return `${pfad} gehört zur Freigabe-Prüfung selbst, der PR braucht ein Approve von ${ANTONIO} (Antonio) auf dem aktuellen Stand.`;
}

function zielHatAlteFassung(ziel, lesen) {
  if (ziel === undefined) return false;
  try {
    return `\n${lesen(ziel, FREIGABE_WERKZEUG) ?? ""}`.includes(`\n${ALTE_FASSUNG_ZEILE}`);
  } catch {
    return false;
  }
}

function kernBefunde({ pull, reviews, dateien, ziel, lesen = inhaltAn, allein }) {
  const pfade = kernPfade(dateien);
  if (pfade.length === 0 || approvesAufKopf(pull, reviews).some(({ user }) => user.login === ANTONIO)) return [];
  const ausnahme = allein && freigabenAufKopf(pull, reviews).length > 0 && zielHatAlteFassung(ziel, lesen);
  return ausnahme ? [] : pfade.map(kernHinweis);
}

function befundeMitStellung(lauf) {
  const { pull, reviews, dateien, basis, kopf, lesen } = lauf;
  const gefunden = [...kernBefunde(lauf), ...freigabeBefunde(pull, reviews, dateien)];
  return [...gefunden, ...updateBefunde({ pull, reviews, dateien, basis, kopf, lesen })];
}

export function befundeFuerLauf(lauf) {
  return befundeMitStellung({ ...lauf, allein: !lauf.imQueue });
}

async function stehtAllein(pull, quellen) {
  try {
    for (const { pr, sha } of await quellen.queueEintraege()) {
      if (pr !== pull.number && (await quellen.liegtVor(sha))) return false;
    }
    return true;
  } catch {
    return false;
  }
}

function hatLabel(pull, name) {
  return (pull.labels ?? []).some((label) => label.name === name);
}

async function istUpdatePull(anderer, { quellen, lesen }, imZweifel) {
  if (hatLabel(anderer, NODE_LABEL)) return true;
  const [basis, kopf] = [anderer.base?.sha, anderer.head?.sha];
  const branch = anderer.head?.ref;
  if (basis === undefined || kopf === undefined) return istUpdate({ pakete: [], node: [], branch });
  try {
    const dateien = (await quellen.dateienVon(anderer.number)).map((pfad) => ({ pfad }));
    const abzweig = quellen.abzweig ? await quellen.abzweig(basis, kopf) : basis;
    return istUpdate(updateRoh({ branch, titel: anderer.title, dateien, basis: abzweig, kopf, lesen }));
  } catch {
    return imZweifel;
  }
}

function wartetageVon(paket) {
  return paket.oekosystem === "actions" ? ACTIONS_WARTE_TAGE : NPM_WARTE_TAGE.get(updateArtBestimmen({ pakete: [paket] }));
}

async function paketAlterBefund(paket, { quellen, jetzt, pfade }) {
  const tage = wartetageVon(paket);
  const zeiten = [];
  for (const stand of String(paket.neu).split(" ")) zeiten.push({ zeit: Date.parse(await quellen.veroeffentlicht(paket.oekosystem, paket.name, stand)), was: "Veröffentlichung" });
  if (paket.oekosystem === "actions") zeiten.push({ zeit: Date.parse(await quellen.ersterPush(paket, pfade)), was: "erster Push dieser Fassung" });
  if (tage === undefined || zeiten.some(({ zeit }) => Number.isNaN(zeit))) return [`Update-PR: Alter von ${paket.name} ${paket.neu} nicht bestimmbar.`];
  const juengste = zeiten.reduce((spaeter, eintrag) => (eintrag.zeit > spaeter.zeit ? eintrag : spaeter));
  if (jetzt - juengste.zeit >= tage * TAG_MS || (await quellen.ersterFix(paket))) return [];
  const datum = new Date(juengste.zeit).toISOString();
  const tag = datum.split("T")[0];
  return [`Update-PR: ${paket.name} ${paket.neu} ist jünger als ${tage} Tage (jüngstes Datum: ${juengste.was} vom ${tag}).`];
}

async function alterBefunde(roh, umfeld) {
  const befunde = [];
  for (const paket of roh.pakete) befunde.push(...(await paketAlterBefund(paket, umfeld)));
  return befunde;
}

function hatAntoniosJa(pull, reviews) {
  return approvesAufKopf(pull, reviews).some(({ user, body }) => user.login === ANTONIO && String(body ?? "").trim() === NODE_JA_TEXT);
}

function nodeStaende(wert) {
  return String(wert).split(/\s+/).filter((teil) => NODE_UNTERGRENZE.test(teil));
}

function geaenderteNodeStaende({ alt, neu }) {
  const vorher = new Set(nodeStaende(alt));
  const staende = nodeStaende(neu);
  const geaendert = staende.filter((stand) => !vorher.has(stand));
  return geaendert.length > 0 ? geaendert : staende;
}

function nodeZielHaupt(node) {
  return Math.max(...node.flatMap(geaenderteNodeStaende).map((stand) => Number(/\d+/.exec(stand)[0])));
}

async function ltsBefunde(roh, { quellen, jetzt }) {
  const haupt = nodeZielHaupt(roh.node);
  const seit = Number.isFinite(haupt) ? Date.parse(await quellen.nodeLtsSeit(haupt)) : Number.NaN;
  if (Number.isNaN(seit)) return ["Node-Hauptversion: das Datum der Active LTS ist nicht bestimmbar."];
  return jetzt - seit < NODE_WARTE_TAGE * TAG_MS ? [`Node ${haupt}: noch nicht ${NODE_WARTE_TAGE} Tage Active LTS.`] : [];
}

async function nodeBefunde({ roh, pull, reviews, umfeld }) {
  const label = hatLabel(pull, NODE_LABEL);
  if (updateArtBestimmen(roh) !== NODE_ART && !label) return [];
  const befunde = label ? [] : [`Node-Hauptversion ohne Label ${NODE_LABEL}.`];
  if (!hatAntoniosJa(pull, reviews)) befunde.push(`Node-Hauptversion braucht Antonios Ja: ein Approve auf dem Stand ${pull.head.sha.slice(0, KURZ)} mit genau dem Text „${NODE_JA_TEXT}“.`);
  return [...befunde, ...(await ltsBefunde(roh, umfeld))];
}

async function zweitesUpdateBefunde(pull, umfeld) {
  for (const { pr, sha } of await umfeld.quellen.queueEintraege()) {
    if (pr !== pull.number && (!umfeld.imQueue || (await umfeld.quellen.liegtVor(sha))) && (await istUpdatePull(await umfeld.quellen.pull(pr), umfeld, true))) return [`Update-PR wartet: #${pr} ist noch in der Merge-Queue, höchstens ein Update zur Zeit.`];
  }
  return [];
}

function eigenePaketDateien(dateien) {
  return new Set(dateien.map(({ pfad }) => pfad).filter((pfad) => PAKET_DATEI.test(pfad)).map((pfad) => pfad.replace("package-lock.json", "package.json")));
}

async function fachPRs(pull, umfeld) {
  const offene = (await umfeld.quellen.offenePRs()).filter((anderer) => anderer.number !== pull.number);
  const fach = [];
  for (const anderer of offene) if (!(await istUpdatePull(anderer, umfeld, false))) fach.push(anderer);
  return fach;
}

async function ueberschneidungBefunde(pull, dateien, umfeld) {
  const eigene = eigenePaketDateien(dateien);
  if (eigene.size === 0) return [];
  const befunde = [];
  for (const { number } of await fachPRs(pull, umfeld)) {
    const gemeinsam = (await umfeld.quellen.dateienVon(number)).filter((pfad) => PAKET_JSON.test(pfad) && eigene.has(pfad));
    if (gemeinsam.length > 0) befunde.push(`Update-PR wartet: der offene PR #${number} ändert ebenfalls ${namenListe(gemeinsam)}.`);
  }
  return befunde;
}

const KERNVERSION = /^(\d+)\.(\d+)\.(\d+)$/;

function kernzahlen(version) {
  return KERNVERSION.exec(String(version))?.slice(1).map(Number);
}

function istAbsenkung({ alt, neu }) {
  const [vorher, nachher] = [kernzahlen(alt), kernzahlen(neu)];
  if (!vorher || !nachher) return false;
  const stelle = vorher.findIndex((zahl, index) => zahl !== nachher[index]);
  return stelle >= 0 && nachher[stelle] < vorher[stelle];
}

function istReineRuecknahme({ pakete, node, neue }) {
  return pakete.length > 0 && node.length === 0 && neue === 0 && pakete.every(istAbsenkung);
}

async function notAusBefunde(roh, { quellen }) {
  if (istReineRuecknahme(roh)) return [];
  const [gesetzt] = await quellen.notAus();
  return gesetzt ? [`Update-PR wartet: Not-Aus, Label ${PAUSE_LABEL} an #${gesetzt.number}.`] : [];
}

async function updateMergeBefunde({ pull, reviews, dateien, basis, kopf, lesen, umfeld }) {
  const roh = updateRoh({ branch: pull.head.ref, titel: pull.title, dateien, basis, kopf, lesen });
  if (!istUpdate(roh)) return [];
  return [
    ...(await notAusBefunde(roh, umfeld)),
    ...(await nodeBefunde({ roh, pull, reviews, umfeld })),
    ...(await alterBefunde(roh, umfeld)),
    ...(await zweitesUpdateBefunde(pull, umfeld)),
    ...(await ueberschneidungBefunde(pull, dateien, umfeld)),
  ];
}

export async function laufBefunde({ pull, reviews, dateien, imQueue, basis, kopf, ziel, lesen = inhaltAn, quellen, jetzt = Date.now() }) {
  const allein = !imQueue || (kernPfade(dateien).length > 0 && zielHatAlteFassung(ziel, lesen) && (await stehtAllein(pull, quellen)));
  const gefunden = befundeMitStellung({ pull, reviews, dateien, imQueue, basis, kopf, ziel, lesen, allein });
  const pfade = dateien.filter(({ status }) => status !== "D").map(({ pfad }) => pfad).filter((pfad) => WORKFLOW_PFAD.test(pfad));
  return [...gefunden, ...(await updateMergeBefunde({ pull, reviews, dateien, basis, kopf, lesen, umfeld: { quellen, jetzt, lesen, imQueue, pfade } }))];
}

async function npmZeit(name, version) {
  const antwort = await fetch(`${NPM_REGISTRY}/${encodeURIComponent(name).replace(/^%40/, "@")}`, { signal: AbortSignal.timeout(NPM_FRIST_MS) });
  if (!antwort.ok) throw new Error(`npm-Registry ${name}: HTTP ${antwort.status}`);
  return (await antwort.json()).time?.[version];
}

async function actionTags(repo, stand) {
  if (!COMMIT_SHA.test(stand)) return new Set([stand]);
  const tags = await fremdeApi(repo, `/tags?per_page=${FREMD_SEITE}`);
  return new Set(tags.filter(({ commit }) => commit.sha === stand).map(({ name }) => name));
}

async function actionRelease(repo, stand) {
  const tags = await actionTags(repo, stand);
  const releases = await fremdeApi(repo, `/releases?per_page=${FREMD_SEITE}`);
  return releases.find(({ tag_name: tag, published_at: seit }) => tags.has(tag) && seit)?.published_at;
}

async function actionZeit(name, stand) {
  const [besitzer, eigenerName] = name.split("/");
  const repo = `${encodeURIComponent(besitzer)}/${encodeURIComponent(eigenerName)}`;
  const release = await actionRelease(repo, stand);
  const commit = (await fremdeApi(repo, `/commits/${encodeURIComponent(stand)}`)).commit?.committer?.date;
  return Date.parse(release) < Date.parse(commit) ? commit : (release ?? commit);
}

const SPANNEN_GRENZE = /^(<=|>=|<|>|=)?\s*(\d+(?:\.\d+)*)/;
const SPANNEN_PRUEFUNG = {
  "<": (unterschied) => unterschied < 0,
  "<=": (unterschied) => unterschied <= 0,
  ">": (unterschied) => unterschied > 0,
  ">=": (unterschied) => unterschied >= 0,
  "=": (unterschied) => unterschied === 0,
};

function versionsUnterschied(links, rechts) {
  const [vorne, hinten] = [links, rechts].map((version) => version.split(".").map(Number));
  const stelle = [...vorne.keys(), ...hinten.keys()].find((i) => (vorne[i] ?? 0) !== (hinten[i] ?? 0));
  return stelle === undefined ? 0 : (vorne[stelle] ?? 0) - (hinten[stelle] ?? 0);
}

function liegtInSpanne(version, spanne) {
  if (typeof spanne !== "string") return false;
  return spanne.split(",").every((teil) => {
    const treffer = SPANNEN_GRENZE.exec(teil.trim());
    if (treffer === null) return false;
    const [, vergleich = "=", grenze] = treffer;
    return SPANNEN_PRUEFUNG[vergleich](versionsUnterschied(version, grenze));
  });
}

function behebtAdvisory({ withdrawn_at: zurueckgezogen, vulnerabilities }, { name, alt, neu }) {
  return zurueckgezogen === null && vulnerabilities.some(({ package: paket, first_patched_version: fix, vulnerable_version_range: spanne }) => paket.ecosystem === NPM && paket.name === name && fix === neu && (spanne === undefined || liegtInSpanne(alt, spanne)));
}

async function ersterFix({ oekosystem, name, alt, neu }) {
  if (oekosystem !== NPM) return false;
  return (await gepruefteAdvisories(`${name}@${alt}`)).some((advisory) => behebtAdvisory(advisory, { name, alt, neu }));
}

const INHALT_FEHLT = /HTTP (?:404|422)\b/;

async function dateiAn(pfad, stand) {
  try {
    const { content } = await api(`/contents/${pfad}?ref=${stand}`);
    return Buffer.from(String(content ?? ""), "base64").toString("utf8");
  } catch (fehler) {
    if (INHALT_FEHLT.test(String(fehler?.message))) return "";
    throw fehler;
  }
}

async function enthaeltFassungen(paket, pfade, stand) {
  const gesucht = String(paket.neu).split(" ");
  const vorhanden = new Set();
  for (const pfad of pfade) {
    for (const fassung of (actionStaende(await dateiAn(pfad, stand)).get(paket.name) ?? "").split(" ")) vorhanden.add(fassung);
  }
  return gesucht.every((fassung) => vorhanden.has(fassung));
}

async function ersterPush(zweig, paket, pfade) {
  const eintraege = (await alleSeiten(`/activity?ref=${encodeURIComponent(zweig)}`)).filter(({ after, timestamp }) => after && timestamp);
  eintraege.sort((fruehere, spaetere) => Date.parse(fruehere.timestamp) - Date.parse(spaetere.timestamp));
  for (const { after, timestamp } of eintraege) {
    if (await enthaeltFassungen(paket, pfade, after)) return timestamp;
  }
  return undefined;
}

export function echteQuellen(pull, gruppenKopf) {
  return {
    veroeffentlicht: (oekosystem, name, stand) => (oekosystem === "actions" ? actionZeit(name, stand) : npmZeit(name, stand)),
    ersterPush: (paket, pfade) => ersterPush(pull.head.ref, paket, pfade),
    ersterFix,
    nodeLtsSeit: async (haupt) => nodeLtsSeit(await nodeListeLesen(), haupt),
    queueEintraege: () => queueEintraege(pull.base.ref),
    liegtVor: async (sha) => VORAUS_STATUS.has((await api(`/compare/${sha}...${gruppenKopf}`)).status),
    pull: (nummer) => api(`/pulls/${nummer}`),
    abzweig: async (basis, kopf) => (await api(`/compare/${basis}...${kopf}`)).merge_base_commit.sha,
    offenePRs: () => alleSeiten("/pulls?state=open"),
    dateienVon: async (nummer) => (await alleSeiten(`/pulls/${nummer}/files`)).map(({ filename }) => filename),
    notAus: () => api(`/${NOT_AUS_ABFRAGE}`),
  };
}

function urteilsVorlage(namen) {
  const abschnitte = [...new Set(namen)].flatMap((name) => [`${PAKET_KOPF}${name}`, ...PFLICHTFELDER.map((feld) => `${feld}: ${PLATZHALTER}`)]);
  return [MIGRATION_KOPF, ...abschnitte].join("\n");
}

function updateEingabeAusgeben({ basis, kopf, branch, titel }) {
  const roh = updateRoh({ branch, titel, dateien: geaenderteDateien(basis, kopf), basis, kopf, lesen: inhaltAn });
  if (!istUpdate(roh)) {
    console.log("Kein Update-PR.");
    return;
  }
  const { art, fehlend, text } = prueferEingabeBauen(roh);
  console.log(`Art: ${art}\nPflichtabschnitte: ${namenListe(fehlend) || "keine"}\n\n${text}`);
  if (fehlend.length > 0) console.log(`\n${urteilsVorlage(fehlend)}`);
}

async function main() {
  if (process.argv[2] === "update-eingabe") {
    const [, , , basis, kopf, branch, titel] = process.argv;
    updateEingabeAusgeben({ basis, kopf, branch, titel });
    return;
  }
  if (process.argv[2] === "schranke") {
    const [, , , , basis] = process.argv;
    const gefunden = kernPfade(geaenderteDateien(basis, undefined));
    for (const pfad of gefunden) console.log(kernHinweis(pfad));
    process.exitCode = gefunden.length > 0 ? EXIT_ROT : 0;
    return;
  }
  const { pr, basis, kopf, ziel, gruppenKopf } = ereignis();
  const pull = await api(`/pulls/${pr}`);
  const reviews = await alleSeiten(`/pulls/${pr}/reviews`);
  const dateien = geaenderteDateien(basis, kopf);
  const imQueue = gruppenKopf !== undefined;
  const gefunden = await laufBefunde({ pull, reviews, dateien, imQueue, basis, kopf, ziel, quellen: echteQuellen(pull, gruppenKopf) });
  for (const zeile of gefunden) console.log(zeile);
  if (gefunden.length > 0) process.exitCode = EXIT_ROT;
}

if (realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
