import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";

import anfrageMitFrist from "./anfrage-mit-frist.js";
import festerImportpfad from "./fester-importpfad.js";
import keineSelbstpruefung from "./keine-selbstpruefung.js";
import keineSpeicherAttrappe from "./keine-speicher-attrappe.js";
import { pfadInDerWurzel } from "./bestand.js";
import { alleKnoten, festerText, nachAnfang, schluesselName, zugriffsName } from "./knoten.js";

const MELDUNG =
  "Ein Test startet sich selbst: spawn/exec/fork mit dem eigenen Dateinamen, oder node --test ohne feste andere Datei (das trifft dann auch diese Datei). Ein Muster wie --test-name-pattern schützt nicht, sobald es den aufrufenden Test trifft; das hat am 13.11. 1.220 Prozesse und 20 GB erzeugt. Teste das Kind in einer eigenen, festen Fixture-Datei, oder nimm für ein Kriterium dieser Datei kriteriumLauf aus test/gemeinsam/kriterium-lauf.mjs.";
const STARTER = new Set(["spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork"]);
const EIGENE_NAMEN = new Set(["__filename"]);
const TESTLAUF = /(^|\s)--test(\s|=|$)/;
const DATEI = /\.[cm]?[jt]s\b/;
const EBENEN = 3;

function aufrufName(aufruf) {
  const { callee } = aufruf;
  if (callee.type === "Identifier") return callee.name;
  return callee.type === "MemberExpression" ? zugriffsName(callee) : undefined;
}

function wert(sourceCode, knoten) {
  if (knoten?.type !== "Identifier") return knoten;
  for (let scope = sourceCode.getScope(knoten); scope; scope = scope.upper) {
    const variable = scope.set.get(knoten.name);
    if (variable === undefined) continue;
    const [definition, ...weitere] = variable.defs;
    const fest = weitere.length === 0 && definition?.kind === "const";
    return fest && definition.node.init ? definition.node.init : knoten;
  }
  return knoten;
}

function sammler(sourceCode) {
  const texte = [];
  const zustand = { eigen: false, unbekannt: false };
  function sammle(knoten, tiefe = 0) {
    const ziel = wert(sourceCode, knoten);
    if (ziel === undefined || tiefe > EBENEN) return;
    const text = festerText(ziel);
    if (text !== undefined) texte.push(text);
    else if (istEigenerName(ziel)) zustand.eigen = true;
    else weiter(ziel, tiefe + 1);
  }
  function weiter(ziel, tiefe) {
    if (ziel.type === "ArrayExpression") ziel.elements.forEach((element) => sammle(element, tiefe));
    else if (ziel.type === "TemplateLiteral") {
      texte.push(...ziel.quasis.map((teil) => teil.value.cooked));
      ziel.expressions.forEach((ausdruck) => sammle(ausdruck, tiefe));
    } else if (istExecPath(ziel)) return;
    else if (ziel.type === "SpreadElement") sammle(ziel.argument, tiefe);
    else if (ziel.type === "CallExpression" && aufrufName(ziel) === "fileURLToPath") sammle(ziel.arguments[0], tiefe);
    else zustand.unbekannt = true;
  }
  return { texte, zustand, sammle };
}

function istEigenerName(ziel) {
  if (ziel.type === "Identifier") return EIGENE_NAMEN.has(ziel.name);
  if (ziel.type !== "MemberExpression") return false;
  if (ziel.object.type === "MetaProperty") return ["url", "filename"].includes(zugriffsName(ziel));
  return isProcessArgv(ziel.object) && ziel.property.value === 1;
}

function istExecPath(ziel) {
  return ziel.type === "MemberExpression" && ziel.object.name === "process" && zugriffsName(ziel) === "execPath";
}

function isProcessArgv(knoten) {
  return knoten.type === "MemberExpression" && knoten.object.type === "Identifier" && knoten.object.name === "process" && zugriffsName(knoten) === "argv";
}

function nennt(texte, datei) {
  const name = basename(datei);
  return texte.some((text) => text.includes(datei) || text.endsWith(`/${name}`) || text === name);
}

function selbstaufrufe(sourceCode, datei) {
  return alleKnoten(sourceCode)
    .filter((knoten) => knoten.type === "CallExpression" && STARTER.has(aufrufName(knoten)))
    .filter((aufruf) => {
      const { texte, zustand, sammle } = sammler(sourceCode);
      aufruf.arguments.forEach((arg) => sammle(arg));
      if (zustand.eigen || nennt(texte, datei)) return true;
      const ganz = texte.join(" ");
      return TESTLAUF.test(ganz) && !DATEI.test(ganz) && !zustand.unbekannt;
    })
    .sort(nachAnfang);
}

const keineSelbstaufruf = {
  meta: { type: "problem", schema: [], messages: { selbst: MELDUNG } },
  create(context) {
    return {
      Program() {
        const datei = pfadInDerWurzel(context.cwd, context.filename);
        for (const aufruf of selbstaufrufe(context.sourceCode, datei)) context.report({ node: aufruf, messageId: "selbst" });
      },
    };
  },
};

const TESTDATEI_ENDUNGEN = [".test.js", ".test.ts", ".test.mjs", ".test.cjs", ".test.mts", ".test.cts"];
const FLACHE_PFADTEILE = 2;
export const QUERSCHNITT_ORDNER = ["anrufpause", "ausfallproben", "betrieb", "einstellungen", "fixtures", "gemeinsam", "helpers", "last", "mandant", "sicherheit", "start", "utils", "werkzeuge"];
const KARTE_DATEI = join(import.meta.dirname, "..", "bausteine.json");

function bereichsNamen() {
  const bausteine = JSON.parse(readFileSync(KARTE_DATEI, "utf8")).bausteine;
  return [...new Set(bausteine.flatMap((eintrag) => [eintrag.baustein, eintrag.testordner].filter(Boolean)))];
}

function falscherOrt(pfad, bereiche) {
  const teile = pfad.split("/");
  if (teile[0] !== "test" || teile.length < FLACHE_PFADTEILE) return false;
  if (teile.length === FLACHE_PFADTEILE) return TESTDATEI_ENDUNGEN.some((endung) => teile[1].endsWith(endung));
  const ordner = teile[1];
  return ordner !== "" && !bereiche.includes(ordner) && !QUERSCHNITT_ORDNER.includes(ordner);
}

const testdateiImBereich = {
  meta: { type: "problem", schema: [], messages: { flach: "Testdatei nicht in einem gültigen Ordner unter test/: Jeder Test liegt in einem Bereichsordner test/<bereich>/<name>.test.js. Bausteine aus tools/bausteine.json: {{bereiche}}. Hilfs- und Querschnittsordner: {{querschnitt}}." } },
  create(context) {
    return {
      Program(node) {
        const bereiche = bereichsNamen();
        if (!falscherOrt(pfadInDerWurzel(context.cwd, context.filename), bereiche)) return;
        context.report({ node, messageId: "flach", data: { bereiche: bereiche.join(", "), querschnitt: QUERSCHNITT_ORDNER.join(", ") } });
      },
    };
  },
};

const ECHT_WARTEN_PFAD = /(^|\/)echt-warten(\.js)?$/;
const AUS_LISTE_STREICHEN = "Datei aus Liste streichen: {{ datei }} nutzt echt-warten nicht mehr.";

function bezugAufEchtWarten(sourceCode) {
  const fest = (knoten) => ECHT_WARTEN_PFAD.test(festerText(knoten) ?? "");
  return alleKnoten(sourceCode).filter((knoten) => {
    if (knoten.type === "ImportDeclaration") return fest(knoten.source);
    if (knoten.type === "ImportExpression") return fest(knoten.source);
    return knoten.type === "CallExpression" && knoten.callee.name === "require" && fest(knoten.arguments[0]);
  });
}

function gelisteteDateien(pfad) {
  return existsSync(pfad) ? JSON.parse(readFileSync(pfad, "utf8")) : [];
}

const keinEchtWarten = {
  meta: {
    type: "problem",
    schema: [{ type: "object", properties: { bestand: { type: "string" }, meldung: { type: "string" } }, required: ["bestand", "meldung"], additionalProperties: false }],
    messages: { gesperrt: "{{ meldung }}", streichen: AUS_LISTE_STREICHEN },
  },
  create(context) {
    const [{ bestand, meldung }] = context.options;
    return {
      Program(programm) {
        const datei = pfadInDerWurzel(context.cwd, context.filename);
        const gelistet = gelisteteDateien(join(context.cwd, bestand)).includes(datei);
        const bezuege = bezugAufEchtWarten(context.sourceCode);
        if (gelistet && bezuege.length === 0) context.report({ node: programm, messageId: "streichen", data: { datei } });
        if (!gelistet) bezuege.forEach((knoten) => context.report({ node: knoten, messageId: "gesperrt", data: { meldung } }));
      },
    };
  },
};

const WACKEL_MUSTER = {
  "fester-port": { name: "fester Port", weg: "listen(0) und den Port aus address().port lesen, nach dem Test schließen." },
  "harter-abschuss": { name: "harter Abschuss", weg: "vorher auf den Datenbankstand oder das Ereignis warten, dann beenden (kill mit SIGTERM)." },
  "geteilter-zustand": { name: "geteilter Zustand", weg: "je Test eigenen Zustand anlegen oder im afterEach zurücksetzen." },
  "echte-uhr": { name: "echte Uhr", weg: "Uhr einspeisen (jumpClock aus test/fake-clock.js) statt Date.now() oder new Date() zu lesen." },
  "feste-wartezeit": { name: "feste Wartezeit", weg: "auf Ereignis warten (Zustand abfragen, bis er erreicht ist) statt eine Zahl abzuwarten." },
};
const TEST_NAMEN = new Set(["test", "it"]);
const ZURUECKSETZEN_NAMEN = new Set(["beforeEach", "afterEach"]);

function istAufrufVon(aufruf, namen) {
  const { callee } = aufruf;
  if (callee.type === "Identifier") return namen.has(callee.name);
  return callee.type === "MemberExpression" && callee.object.type === "Identifier" && namen.has(callee.object.name);
}

function testKoerper(knoten, namen = TEST_NAMEN) {
  for (let aktuell = knoten; aktuell?.parent; aktuell = aktuell.parent) {
    const { parent } = aktuell;
    const funktion = aktuell.type === "FunctionExpression" || aktuell.type === "ArrowFunctionExpression";
    if (funktion && parent.type === "CallExpression" && parent.arguments.includes(aktuell) && istAufrufVon(parent, namen)) return aktuell;
  }
  return undefined;
}

function veraenderlich(definition) {
  return definition.type === "Variable" && definition.parent.kind !== "const";
}

function wirdGeteilt(variable) {
  if (!variable.defs.some(veraenderlich)) return false;
  const schreibend = variable.references.filter((bezug) => bezug.isWrite() && !bezug.init);
  if (schreibend.some((bezug) => testKoerper(bezug.identifier, ZURUECKSETZEN_NAMEN) !== undefined)) return false;
  const schreiber = new Set(schreibend.map((bezug) => testKoerper(bezug.identifier)).filter((koerper) => koerper !== undefined));
  const leser = variable.references.filter((bezug) => bezug.isRead()).map((bezug) => testKoerper(bezug.identifier));
  return schreiber.size > 0 && leser.some((lesend) => lesend !== undefined && !schreiber.has(lesend));
}

function geteilteVariablen(sourceCode) {
  const { globalScope } = sourceCode.scopeManager;
  const modul = globalScope.childScopes.find((bereich) => bereich.type === "module") ?? globalScope;
  return modul.variables.filter(wirdGeteilt).map((variable) => variable.identifiers[0]);
}

const VERBINDUNGS_NAMEN = new Set(["listen", "connect", "createConnection"]);
const SIGKILL_NUMMER = 9;
const HARTE_SIGNALE = new Set(["SIGKILL", SIGKILL_NUMMER]);
const WARTE_NAMEN = new Set(["sleep", "delay"]);
const FRIST_NAMEN = new Set(["setTimeout", "setInterval"]);

function festeZahl(sourceCode, argument) {
  const zahl = wert(sourceCode, argument)?.value;
  return typeof zahl === "number" && zahl > 0;
}

function festeFrist(sourceCode, aufruf) {
  const name = aufrufName(aufruf);
  if (WARTE_NAMEN.has(name)) return festeZahl(sourceCode, aufruf.arguments[0]);
  return aufruf.callee.type === "MemberExpression" && FRIST_NAMEN.has(name) && festeZahl(sourceCode, aufruf.arguments[1]);
}

function istGlobalDate(knoten) {
  return knoten?.type === "MemberExpression" && knoten.object.name === "globalThis" && zugriffsName(knoten) === "Date";
}

function echteUhr(knoten) {
  if (knoten.type === "NewExpression") return istGlobalDate(knoten.callee) && knoten.arguments.length === 0;
  return knoten.type === "CallExpression" && istGlobalDate(knoten.callee.object) && zugriffsName(knoten.callee) === "now";
}

function festerPortArgument(sourceCode, argument) {
  const knoten = wert(sourceCode, argument);
  if (knoten?.type === "ObjectExpression") return knoten.properties.some((eigenschaft) => schluesselName(eigenschaft) === "port" && festerPortArgument(sourceCode, eigenschaft.value));
  const port = knoten?.value;
  return (typeof port === "number" || typeof port === "string") && Number(port) > 0;
}

function wackelFunde(sourceCode) {
  const aufrufe = alleKnoten(sourceCode).filter((knoten) => knoten.type === "CallExpression");
  const uhrKnoten = alleKnoten(sourceCode).filter(echteUhr);
  const harteSignale = (aufruf) => aufruf.arguments.some((argument) => HARTE_SIGNALE.has(argument.type === "Literal" ? argument.value : festerText(argument)));
  return [
    ...geteilteVariablen(sourceCode).map((knoten) => ({ knoten, muster: "geteilter-zustand" })),
    ...aufrufe.filter((aufruf) => VERBINDUNGS_NAMEN.has(aufrufName(aufruf)) && festerPortArgument(sourceCode, aufruf.arguments[0])).map((knoten) => ({ knoten, muster: "fester-port" })),
    ...aufrufe.filter((aufruf) => aufrufName(aufruf) === "kill" && harteSignale(aufruf)).map((knoten) => ({ knoten, muster: "harter-abschuss" })),
    ...uhrKnoten.map((knoten) => ({ knoten, muster: "echte-uhr" })),
    ...aufrufe.filter((aufruf) => festeFrist(sourceCode, aufruf)).map((knoten) => ({ knoten, muster: "feste-wartezeit" })),
  ];
}

const keinWackelMuster = {
  meta: {
    type: "problem",
    schema: [{ type: "object", properties: { bestand: { type: "string" }, zusatz: { type: "object" } }, required: ["bestand"], additionalProperties: false }],
    messages: {
      gefunden: "Wackel-Muster „{{ name }}“: Der Test wird zufällig rot. Richtig: {{ weg }}",
      streichen: "Datei aus Liste streichen: {{ datei }} hat das Muster {{ muster }} nicht mehr.",
      senken: "Zahl in der Liste senken: {{ datei }} hat das Muster {{ muster }} nur noch {{ stellen }}-mal, gelistet sind {{ zahl }}.",
    },
  },
  create(context) {
    const [{ bestand, zusatz = {} }] = context.options;
    return {
      Program(programm) {
        const datei = pfadInDerWurzel(context.cwd, context.filename);
        const pfad = join(context.cwd, bestand);
        const gelistet = { ...(existsSync(pfad) ? JSON.parse(readFileSync(pfad, "utf8")) : {})[datei], ...zusatz[datei] };
        const funde = wackelFunde(context.sourceCode);
        const stellenVon = (muster) => funde.filter((fund) => fund.muster === muster).length;
        for (const [muster, zahl] of Object.entries(gelistet)) {
          const stellen = stellenVon(muster);
          if (stellen === 0) context.report({ node: programm, messageId: "streichen", data: { datei, muster } });
          else if (stellen < zahl) context.report({ node: programm, messageId: "senken", data: { datei, muster, stellen, zahl } });
        }
        const ueberzaehlig = funde.filter((fund) => stellenVon(fund.muster) > (gelistet[fund.muster] ?? 0));
        for (const { knoten, muster } of ueberzaehlig) context.report({ node: knoten, messageId: "gefunden", data: WACKEL_MUSTER[muster] });
      },
    };
  },
};

const GEMESSEN_NAME = /Ms$|^gemessen$/;
const OBERGRENZE_OPERATOREN = new Map([["<", "links"], ["<=", "links"], [">", "rechts"], [">=", "rechts"]]);
const AUSFALLPROBEN_ORDNER = "test/ausfallproben/";

function gemessenerName(knoten) {
  if (knoten.type === "Identifier") return knoten.name;
  return knoten.type === "MemberExpression" ? zugriffsName(knoten) : undefined;
}

function festeObergrenzen(sourceCode) {
  return alleKnoten(sourceCode)
    .filter((knoten) => knoten.type === "BinaryExpression" && OBERGRENZE_OPERATOREN.has(knoten.operator))
    .filter((knoten) => {
      const gemessenLinks = OBERGRENZE_OPERATOREN.get(knoten.operator) === "links";
      const grenze = wert(sourceCode, gemessenLinks ? knoten.right : knoten.left);
      return GEMESSEN_NAME.test(gemessenerName(gemessenLinks ? knoten.left : knoten.right) ?? "") && grenze.type === "Literal" && typeof grenze.value === "number";
    })
    .sort(nachAnfang);
}

const keineWanduhrObergrenze = {
  meta: {
    type: "problem",
    schema: [{ type: "object", properties: { ausnahmen: { type: "object", additionalProperties: { type: "integer", minimum: 1 } } }, required: ["ausnahmen"], additionalProperties: false }],
    messages: {
      gefunden: "Feste Wanduhr-Obergrenze: Die Messung schwankt unter Runner-Last und macht den Test zufällig rot. Richtig: die Uhr einspeisen (Vorbild test/ausfallproben/ausfallprobe-instanz-tod-laststabil.test.js) und den genauen Wert prüfen, oder den Abstand zur Last messen statt einer festen Obergrenze.",
      streichen: "Datei aus Liste streichen: {{ datei }} hat keine feste Wanduhr-Obergrenze mehr.",
      "zahl-senken": "Zahl senken: {{ datei }} hat nur noch {{ ist }} feste Wanduhr-Obergrenzen, geführt sind {{ soll }} (eslint.config.js, WANDUHR_OBERGRENZE_AUSNAHMEN).",
    },
  },
  create(context) {
    const [{ ausnahmen }] = context.options;
    return {
      Program(programm) {
        const datei = pfadInDerWurzel(context.cwd, context.filename);
        if (!datei.startsWith(AUSFALLPROBEN_ORDNER)) return;
        const funde = festeObergrenzen(context.sourceCode);
        const soll = ausnahmen[datei] ?? 0;
        if (soll > 0 && funde.length === 0) context.report({ node: programm, messageId: "streichen", data: { datei } });
        else if (funde.length < soll) context.report({ node: programm, messageId: "zahl-senken", data: { datei, ist: funde.length, soll } });
        funde.slice(soll).forEach((knoten) => context.report({ node: knoten, messageId: "gefunden" }));
      },
    };
  },
};

export default {
  meta: { name: "hermes-tests" },
  rules: {
    "keine-selbstaufruf": keineSelbstaufruf,
    "keine-selbstpruefung": keineSelbstpruefung,
    "fester-importpfad": festerImportpfad,
    "anfrage-mit-frist": anfrageMitFrist,
    "keine-speicher-attrappe": keineSpeicherAttrappe,
    "testdatei-im-bereich": testdateiImBereich,
    "kein-echt-warten": keinEchtWarten,
    "kein-wackel-muster": keinWackelMuster,
    "keine-wanduhr-obergrenze": keineWanduhrObergrenze,
  },
};
