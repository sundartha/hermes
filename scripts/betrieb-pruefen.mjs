#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { HERMES_RENDER_SERVICE_ID } from "../src/elevenlabs/init-webhook-ziel.ts";

const EXIT_ROT = 1;
const ARGV_OFFSET = 2;
const REGELN = "docs/betrieb/grafana/alarmregeln.json";
const ANRUFREGELN = "docs/betrieb/grafana/anrufregeln.json";
const BETRIEBSREGELN = "docs/betrieb/grafana/betriebsregeln.json";
const HERMES_TOKEN = /hermes_[A-Za-z0-9_]+/g;
const BEZEICHNER = /[A-Za-z_:][A-Za-z0-9_:]*(?![A-Za-z0-9_:]|\s*\()/g;
const NACHKOMMA = 6;
const DASHBOARD = "docs/betrieb/grafana/dashboard.json";
const QUELLEN = ["src/utils/telemetrie.ts", "src/utils/betriebsmessung.ts"];
const SEITEN = "docs/betrieb/alarme";
const ABSCHNITTE = ["Symptom", "Prüfen", "Beheben", "Eskalieren"];

function parseWurzel(argv) {
  const stelle = argv.indexOf("--wurzel");
  if (stelle === -1) return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  return path.resolve(argv[stelle + 1]);
}

function befundeFuer(wurzel, regel) {
  const erwartet = `${SEITEN}/${regel.uid}.md`;
  if (regel.annotations?.runbook_url !== erwartet) {
    return [`${regel.uid}: runbook_url muss ${erwartet} sein`];
  }
  const datei = path.join(wurzel, erwartet);
  if (!fs.existsSync(datei)) return [`${regel.uid}: Seite ${erwartet} fehlt`];
  const zeilen = fs.readFileSync(datei, "utf8").split("\n");
  return ABSCHNITTE.filter((name) => !zeilen.includes(`## ${name}`)).map(
    (name) => `${regel.uid}: Abschnitt "## ${name}" fehlt in ${erwartet}`,
  );
}

const NUR_PRODUKTION = `instance=~"${HERMES_RENDER_SERVICE_ID}-.+"`;
const GESTARTET = `hermes_call_started_total{${NUR_PRODUKTION}}`;
const KENNZAHL_MIT_FILTER = /(hermes_\w+)(\{(?:[^"}]|"[^"]*")*\})?/g;

function optionaleRegeln(wurzel, name) {
  const datei = path.join(wurzel, name);
  return fs.existsSync(datei) ? JSON.parse(fs.readFileSync(datei, "utf8")) : [];
}

function anrufRegeln(wurzel) {
  return optionaleRegeln(wurzel, ANRUFREGELN);
}

function fehlerquote(burnrate, fenster) {
  const gesamt = `sum(increase(${burnrate.gesamt}[${fenster}]))`;
  const teil = burnrate.fehler
    ? `sum(increase(${burnrate.fehler}[${fenster}]))`
    : `(${gesamt} - sum(increase(${burnrate.gut}[${fenster}])))`;
  return `${teil} / ${gesamt}`;
}

function schwelle(burnrate, faktor) {
  return Number((faktor * (1 - burnrate.slo)).toFixed(NACHKOMMA));
}

export function burnrateAusdruck(burnrate) {
  const paare = burnrate.fenster.map(([lang, kurz, faktor]) => {
    const grenze = schwelle(burnrate, faktor);
    const menge = `sum(increase(${burnrate.menge ?? GESTARTET}[${lang}])) >= ${burnrate.mindestAnrufe}`;
    return `(${fehlerquote(burnrate, lang)} > ${grenze} and ${fehlerquote(burnrate, kurz)} > ${grenze} and ${menge})`;
  });
  return paare.join(" or ");
}

function regelModell(regel, refId) {
  return regel.data.find((zeile) => zeile.refId === refId).model;
}

function regelAusdruck(regel) {
  return regelModell(regel, "A").expr;
}

function ausdruckBefund(regel) {
  const befunde = [];
  if (regelAusdruck(regel) !== burnrateAusdruck(regel.burnrate)) {
    befunde.push(`${regel.uid}: expr weicht von burnrate ab`);
  }
  if (regel.noDataState !== "OK") befunde.push(`${regel.uid}: noDataState muss OK sein`);
  return befunde;
}

function sollBefund(regel) {
  const { evaluator } = regelModell(regel, "C").conditions[0];
  const ist = [evaluator.type, evaluator.params[0], regel.for, regel.noDataState];
  const soll = [regel.soll?.vergleich, regel.soll?.wert, regel.soll?.dauer, regel.soll?.ohneDaten];
  const gleich = soll.every((wert, stelle) => wert !== undefined && wert === ist[stelle]);
  return gleich ? [] : [`${regel.uid}: Schwelle, Dauer oder noDataState weicht von soll ab`];
}

function kennzahlBefunde(regel, namen) {
  const woerter = regelAusdruck(regel).match(BEZEICHNER) ?? [];
  const genannt = woerter.filter((wort) => wort.includes("_"));
  if (genannt.length === 0) return [`${regel.uid}: expr nennt keine Kennzahl`];
  return genannt
    .filter((wort) => !namen.some((name) => deckt(wort, name)))
    .map((wort) => `${regel.uid}: Kennzahl ${wort} gibt es nicht`);
}

function hermesTokenBefunde(vorsatz, ausdruck, namen) {
  const woerter = ausdruck.match(HERMES_TOKEN) ?? [];
  return [...new Set(woerter)]
    .filter((wort) => !namen.some((name) => deckt(wort, name)))
    .map((wort) => `${vorsatz}: Kennzahl ${wort} gibt es nicht`);
}

function nichtEingegrenzte(ausdruck) {
  const erlaubt = [`{${NUR_PRODUKTION},`, `{${NUR_PRODUKTION}}`];
  return [...ausdruck.matchAll(KENNZAHL_MIT_FILTER)]
    .filter(([, , filter = ""]) => !erlaubt.some((anfang) => filter.startsWith(anfang)))
    .map(([, name]) => name);
}

function produktionBefunde(regel) {
  const namen = regel.data.flatMap(({ model }) => nichtEingegrenzte(model.expr ?? ""));
  return [...new Set(namen)].map(
    (name) => `${regel.uid}: Kennzahl ${name} ist nicht auf die Produktion eingegrenzt`,
  );
}

function betriebBefunde(wurzel, regeln) {
  return regeln.flatMap((regel) => [
    ...befundeFuer(wurzel, regel),
    ...sollBefund(regel),
    ...kennzahlBefunde(regel, kennzahlNamen(wurzel).namen),
  ]);
}

function ausdruckKennzahlBefunde(wurzel, regeln) {
  const { namen } = kennzahlNamen(wurzel);
  return regeln.flatMap((regel) => hermesTokenBefunde(regel.uid, regelAusdruck(regel), namen));
}

function quellenBefunde(wurzel) {
  return kennzahlNamen(wurzel).befunde;
}

export function pruefeAlarme(wurzel) {
  const regeln = JSON.parse(fs.readFileSync(path.join(wurzel, REGELN), "utf8"));
  const anruf = anrufRegeln(wurzel);
  const betrieb = optionaleRegeln(wurzel, BETRIEBSREGELN);
  return [
    ...quellenBefunde(wurzel),
    ...regeln.flatMap((regel) => befundeFuer(wurzel, regel)),
    ...ausdruckKennzahlBefunde(wurzel, regeln),
    ...anruf.flatMap((regel) => [...befundeFuer(wurzel, regel), ...ausdruckBefund(regel)]),
    ...ausdruckKennzahlBefunde(wurzel, anruf),
    ...betriebBefunde(wurzel, betrieb),
    ...[...regeln, ...anruf, ...betrieb].flatMap(produktionBefunde),
  ];
}

function ausgeloest(regel, fenster) {
  const burnrate = regel.burnrate;
  const paar = burnrate.fenster.find(([lang, kurz, faktor]) => {
    const grenze = schwelle(burnrate, faktor);
    return (
      fenster[lang].quote > grenze &&
      fenster[kurz].quote > grenze &&
      fenster[lang].anrufe >= burnrate.mindestAnrufe
    );
  });
  return paar ? [{ uid: regel.uid, fenster: `${paar[0]}+${paar[1]}` }] : [];
}

export function probeAnrufregeln(wurzel, daten) {
  return anrufRegeln(wurzel).flatMap((regel) =>
    daten[regel.uid] ? ausgeloest(regel, daten[regel.uid]) : [],
  );
}

const NAMENSLITERAL = /"(hermes\.[a-z0-9_.]+)"/g;
const EINHEIT_ENDUNG = new Map([
  ["ms", "_milliseconds"],
  ["s", "_seconds"],
]);
const AUFRUF_ANZEIGE = 40;
const ANLAGE_BEGINN = /\bcreate[A-Z]\w*\(/g;
const ANLAGE_KOPF = /^\(\s*("hermes\.[a-z0-9_.]+"|[A-Za-z_][\w.]*)\s*(,\s*\{)?/;
const EINHEIT_LITERAL = /\bunit:\s*"([^"]*)"/;

function aufrufText(text, beginn) {
  let tiefe = 0;
  for (let i = beginn; i < text.length; i += 1) {
    if (text[i] === "(") tiefe += 1;
    else if (text[i] === ")" && --tiefe === 0) return text.slice(beginn, i + 1);
  }
  return text.slice(beginn);
}

function anlagen(text) {
  return [...text.matchAll(ANLAGE_BEGINN)].map((treffer) => {
    const aufruf = aufrufText(text, treffer.index + treffer[0].length - 1);
    const kopf = ANLAGE_KOPF.exec(aufruf);
    const einheit = EINHEIT_LITERAL.exec(aufruf);
    const mitOptionen = Boolean(kopf?.[2]);
    const hatEinheit = /\bunit\b/.test(aufruf);
    const zweitesArgument = /^\(\s*[^,()]+,/.test(aufruf);
    return {
      aufruf,
      bezeichner: kopf?.[1].replaceAll('"', ""),
      literalName: kopf?.[1].startsWith('"') ?? false,
      einheit: einheit?.[1],
      eindeutig: mitOptionen ? Boolean(einheit) || !hatEinheit : !zweitesArgument,
    };
  });
}

function bezeichnerNamen(text) {
  const tabelle = new Map();
  for (const treffer of text.matchAll(/(?:^|[\s,{])(\w+)\s*[:=]\s*"(hermes\.[a-z0-9_.]+)"/g)) {
    tabelle.set(treffer[1], treffer[2]);
    tabelle.set(`NAMEN.${treffer[1]}`, treffer[2]);
  }
  return tabelle;
}

function quellenKennzahlen(quelle, text) {
  const tabelle = bezeichnerNamen(text);
  const einheiten = new Map();
  const befunde = [];
  for (const anlage of anlagen(text)) {
    const { bezeichner, einheit } = anlage;
    const name = anlage.literalName ? bezeichner : tabelle.get(bezeichner);
    if (!anlage.eindeutig || !bezeichner)
      befunde.push(`${quelle}: Einheit in ${anlage.aufruf.slice(0, AUFRUF_ANZEIGE)} nicht ablesbar`);
    else if (!einheit) continue;
    else if (!name) befunde.push(`${quelle}: Name ${bezeichner} nicht aufzulösen`);
    else if (EINHEIT_ENDUNG.has(einheit)) einheiten.set(name, einheit);
    else befunde.push(`${name}: Einheit ${einheit} unbekannt`);
  }
  const literale = [...text.matchAll(NAMENSLITERAL)].map((treffer) => treffer[1]);
  const namen = [...new Set(literale)].map((name) => ({
    name,
    endung: EINHEIT_ENDUNG.get(einheiten.get(name)) ?? "",
  }));
  return { namen, befunde };
}

function kennzahlNamen(wurzel) {
  const alle = QUELLEN.map((quelle) =>
    quellenKennzahlen(quelle, fs.readFileSync(path.join(wurzel, quelle), "utf8")),
  );
  const nachName = new Map();
  for (const eintrag of alle.flatMap((quelle) => quelle.namen)) {
    const bisher = nachName.get(eintrag.name);
    if (!bisher || (bisher.endung === "" && eintrag.endung !== "")) nachName.set(eintrag.name, eintrag);
  }
  return {
    namen: [...nachName.values()],
    befunde: alle.flatMap((eintrag) => eintrag.befunde),
  };
}

const TOKEN_ZEICHEN = /[A-Za-z0-9_:]/;
const SUFFIXE = ["_bucket", "_sum", "_count", "_total"];

function endetAlsToken(rest) {
  if (rest === "" || "{[) ".includes(rest[0])) return true;
  return SUFFIXE.some(
    (suffix) => rest.startsWith(suffix) && !TOKEN_ZEICHEN.test(rest[suffix.length] ?? ""),
  );
}

function deckt(ausdruck, { name, endung }) {
  const metrik = name.replaceAll(".", "_") + endung;
  let von = ausdruck.indexOf(metrik);
  while (von !== -1) {
    const davor = von === 0 ? "" : ausdruck[von - 1];
    if (!TOKEN_ZEICHEN.test(davor) && endetAlsToken(ausdruck.slice(von + metrik.length)))
      return true;
    von = ausdruck.indexOf(metrik, von + 1);
  }
  return false;
}

export function pruefePanels(wurzel) {
  const datei = path.join(wurzel, DASHBOARD);
  if (!fs.existsSync(datei)) return [`${DASHBOARD} fehlt`];
  const { namen, befunde } = kennzahlNamen(wurzel);
  if (namen.length === 0) return ["keine Kennzahlen in den Quellen gefunden"];
  const ausdruecke = JSON.parse(fs.readFileSync(datei, "utf8")).panels.flatMap((panel) =>
    (panel.targets ?? []).map((ziel) => ziel.expr),
  );
  const ohnePanel = namen
    .filter((name) => !ausdruecke.some((ausdruck) => deckt(ausdruck, name)))
    .map((eintrag) => `${eintrag.name}: kein Panel in ${DASHBOARD}`);
  const unbekannt = ausdruecke.flatMap((ausdruck) =>
    hermesTokenBefunde("dashboard.json", ausdruck, namen),
  );
  return [...befunde, ...ohnePanel, ...unbekannt];
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(ARGV_OFFSET);
  const wurzel = parseWurzel(argv);
  const probe = argv.indexOf("--probe");
  if (probe !== -1) {
    console.log(JSON.stringify(probeAnrufregeln(wurzel, JSON.parse(argv[probe + 1]))));
    process.exit(0);
  }
  if (argv.includes("--regeln")) {
    const ausgabe = anrufRegeln(wurzel).map((regel) => ({
      uid: regel.uid,
      noDataState: regel.noDataState,
      expr: regelAusdruck(regel),
    }));
    console.log(JSON.stringify(ausgabe));
    process.exit(0);
  }
  const befunde = [
    ...pruefeAlarme(wurzel),
    ...(argv.includes("--panels") ? pruefePanels(wurzel) : []),
  ];
  for (const befund of befunde) console.error(befund);
  process.exit(befunde.length > 0 ? EXIT_ROT : 0);
}
