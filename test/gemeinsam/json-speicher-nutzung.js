import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import ts from "typescript";

export const NENNUNGEN = ["store/json", "STORE_BACKEND", "storeBackend"];

const HILFEN = new Set(["startServer", "startServerExpectExit", "tempDataDir", "readStore", "waitForStoreState"]);
const EINGAENGE = new Set(["src/store.js", "src/server.js", "src/app.js"]);
const SERVERDATEI = "src/server.js";
const POSTGRES_HILFEN = new Set([
  "test/pg-helpers.js",
  "test/pglite-helfer.js",
  "test/abrechnung/server-mit-testdatenbank.js",
  "test/anrufe/hermes-mit-postgres.js",
  "test/gemeinsam/echtes-postgres.js",
]);
const STARTER = new Set(["spawn", "spawnSync", "fork", "execFile", "execFileSync"]);
const CODE_ENDUNGEN = new Set([".js", ".mjs", ".cjs", ".ts"]);
const LISTEN_ORDNER = "test/gemeinsam/json-bestand";
const LISTEN_ENDUNG = ".txt";
const BEREICHE = new Set([
  "abrechnung",
  "anmeldung",
  "anrufe",
  "ausfallproben",
  "betrieb",
  "einstellungen",
  "gemeinsam",
  "helpers",
  "last",
  "mandant",
  "nummern",
  "posteingang",
  "rueckfrage",
  "sicherheit",
  "start",
  "utils",
  "website-onboarding",
  "werkzeuge",
  "wurzel",
]);
const WURZEL_BEREICH = "wurzel";
const PFADTEILE_IN_DER_WURZEL = 2;
const OBERGRENZE = /^obergrenze (\d+)$/;

const nennt = (quelle) => NENNUNGEN.some((wort) => quelle.includes(wort));
const ohneAbfrage = (angabe) => angabe.split("?")[0];
const parse = (pfad, quelle) => ts.createSourceFile(pfad, quelle, ts.ScriptTarget.Latest, true);
const textVon = (knoten) => (knoten && ts.isStringLiteralLike(knoten) ? knoten.text : undefined);

function alleKnoten(wurzel) {
  const knoten = [];
  const sammle = (eintrag) => {
    knoten.push(eintrag);
    ts.forEachChild(eintrag, sammle);
  };
  sammle(wurzel);
  return knoten;
}

function aufrufName({ expression }) {
  if (ts.isPropertyAccessExpression(expression)) return expression.name.text;
  return ts.isIdentifier(expression) ? expression.text : undefined;
}

const istNachladen = (knoten) =>
  ts.isCallExpression(knoten) &&
  (knoten.expression.kind === ts.SyntaxKind.ImportKeyword || aufrufName(knoten) === "require");

const istImportAdresse = (knoten) =>
  ts.isNewExpression(knoten) &&
  knoten.expression.getText() === "URL" &&
  knoten.arguments?.[1]?.getText() === "import.meta.url";

function angabeIn(knoten) {
  if (ts.isImportDeclaration(knoten) || ts.isExportDeclaration(knoten)) return textVon(knoten.moduleSpecifier);
  if (!istNachladen(knoten) && !istImportAdresse(knoten)) return undefined;
  const [erstes] = knoten.arguments;
  return erstes && ts.isTemplateExpression(erstes) ? erstes.head.text : textVon(erstes);
}

function codeText(knoten) {
  if (ts.isStringLiteralLike(knoten)) return knoten.text;
  if (!ts.isTemplateExpression(knoten)) return undefined;
  return knoten.head.text + knoten.templateSpans.map((teil) => `0${teil.literal.text}`).join("");
}

const ausDerWurzel = (angabe) => ohneAbfrage(angabe).replace(/^(\.{1,2}\/)+/, "");

function kindprozessLaedt(knoten) {
  const text = codeText(knoten);
  if (!text?.includes("src/")) return false;
  return alleKnoten(parse("kind.js", text)).some((innen) => EINGAENGE.has(ausDerWurzel(angabeIn(innen) ?? "")));
}

function startetServer(knoten) {
  if (!ts.isCallExpression(knoten) || !STARTER.has(aufrufName(knoten))) return false;
  return knoten.arguments.some((wert) => {
    const werte = ts.isArrayLiteralExpression(wert) ? wert.elements : [wert];
    return werte.some((eintrag) => ausDerWurzel(textVon(eintrag) ?? "") === SERVERDATEI);
  });
}

function ziel(datei, angabe) {
  if (!angabe?.startsWith(".")) return undefined;
  return path.posix.join(path.posix.dirname(datei), ohneAbfrage(angabe));
}

function gebundeneNamen(muster) {
  if (!ts.isObjectBindingPattern(muster)) return undefined;
  if (muster.elements.some((element) => element.dotDotDotToken)) return undefined;
  return muster.elements.map((element) => (element.propertyName ?? element.name).getText());
}

function nachgeladeneNamen(aufruf) {
  const warten = aufruf.parent;
  if (!ts.isAwaitExpression(warten) || !ts.isVariableDeclaration(warten.parent)) return undefined;
  return gebundeneNamen(warten.parent.name);
}

const bindung = (lokal, von, name) => ({ lokal, von, name });

function importBindungen(datei, anweisung) {
  const von = ziel(datei, textVon(anweisung.moduleSpecifier));
  const { name, namedBindings } = anweisung.importClause ?? {};
  const bindungen = name ? [bindung(name.text, von, "default")] : [];
  if (!namedBindings) return bindungen;
  if (ts.isNamespaceImport(namedBindings)) return [...bindungen, bindung(namedBindings.name.text, von)];
  const einzeln = namedBindings.elements.map((element) =>
    bindung(element.name.text, von, (element.propertyName ?? element.name).text),
  );
  return [...bindungen, ...einzeln];
}

function deklarierteNamen(anweisung) {
  if (ts.isFunctionDeclaration(anweisung) || ts.isClassDeclaration(anweisung)) {
    return anweisung.name ? [anweisung.name.text] : ["default"];
  }
  if (ts.isExportAssignment(anweisung)) return ["default"];
  if (!ts.isVariableStatement(anweisung)) return [];
  return anweisung.declarationList.declarations.flatMap(({ name }) =>
    ts.isIdentifier(name) ? [name.text] : name.elements.flatMap((element) => element.name?.getText() ?? []),
  );
}

const istEigenschaft = (knoten) => ts.isPropertyAccessExpression(knoten.parent) && knoten.parent.name === knoten;

function verwendeteMitglieder(knoten) {
  const { parent } = knoten;
  if (ts.isPropertyAccessExpression(parent) && parent.expression === knoten) return [parent.name.text];
  const zerlegt = ts.isVariableDeclaration(parent) && parent.initializer === knoten;
  return zerlegt ? gebundeneNamen(parent.name) : undefined;
}

const bezug = (knoten) => ({ lokal: knoten.text, namen: verwendeteMitglieder(knoten) });

function anweisungLesen(datei, anweisung, mitPostgres) {
  const knoten = alleKnoten(anweisung);
  const namen = knoten.filter((eintrag) => ts.isIdentifier(eintrag));
  const laedtEingang = (eintrag) =>
    EINGAENGE.has(ziel(datei, angabeIn(eintrag))) || kindprozessLaedt(eintrag) || startetServer(eintrag);
  const eingang = !mitPostgres && knoten.some(laedtEingang);
  const hilfe = namen.some((eintrag) => HILFEN.has(eintrag.text));
  return {
    eingang,
    hilfe,
    deklariert: deklarierteNamen(anweisung),
    beimLaden: !ts.isFunctionDeclaration(anweisung) && !ts.isClassDeclaration(anweisung) &&
      !ts.isVariableStatement(anweisung) && !ts.isExportAssignment(anweisung),
    bezuege: namen.filter((eintrag) => !istEigenschaft(eintrag)).map(bezug),
    nachgeladen: knoten
      .filter(istNachladen)
      .map((aufruf) => ({ von: ziel(datei, angabeIn(aufruf)), namen: nachgeladeneNamen(aufruf) })),
  };
}

const hatZusatz = (anweisung, zusatz) =>
  ts.canHaveModifiers(anweisung) && (ts.getModifiers(anweisung) ?? []).some(({ kind }) => kind === zusatz);

function exporteVon(datei, anweisung) {
  if (ts.isExportAssignment(anweisung)) return [{ als: "default", lokal: "default" }];
  if (hatZusatz(anweisung, ts.SyntaxKind.ExportKeyword)) {
    const standard = hatZusatz(anweisung, ts.SyntaxKind.DefaultKeyword);
    return deklarierteNamen(anweisung).map((name) => ({ als: standard ? "default" : name, lokal: name }));
  }
  if (!ts.isExportDeclaration(anweisung)) return [];
  const von = ziel(datei, textVon(anweisung.moduleSpecifier));
  const { exportClause } = anweisung;
  if (!exportClause) return [{ stern: von }];
  if (ts.isNamespaceExport(exportClause)) return [{ als: exportClause.name.text, von }];
  return exportClause.elements.map((element) => {
    const name = (element.propertyName ?? element.name).text;
    return von ? { als: element.name.text, von, name } : { als: element.name.text, lokal: name };
  });
}

function modulLesen(datei, quelle) {
  const { statements } = parse(datei, quelle);
  const importe = statements.filter((anweisung) => ts.isImportDeclaration(anweisung));
  const rest = statements.filter((anweisung) => !ts.isImportDeclaration(anweisung));
  const mitPostgres = statements
    .flatMap(alleKnoten)
    .some((knoten) => POSTGRES_HILFEN.has(ziel(datei, angabeIn(knoten))));
  return {
    importe: importe.flatMap((anweisung) => importBindungen(datei, anweisung)),
    geladen: statements.map((anweisung) => ziel(datei, textVon(anweisung.moduleSpecifier))),
    kopf: importe.map((anweisung) => anweisungLesen(datei, anweisung, mitPostgres)),
    anweisungen: rest.map((anweisung) => anweisungLesen(datei, anweisung, mitPostgres)),
    exporte: statements.flatMap((anweisung) => exporteVon(datei, anweisung)),
    stand: { lokal: new Set(), exporte: new Set(), beimLaden: false, nutzt: false },
  };
}

function trifft(module, von, namen) {
  const stand = module.get(von)?.stand;
  if (!stand) return false;
  if (stand.beimLaden) return true;
  return namen ? namen.some((name) => stand.exporte.has(name)) : stand.exporte.size > 0;
}

function nutztAnweisung(module, modul, anweisung) {
  const ueberBezug = ({ lokal, namen }) => {
    if (modul.stand.lokal.has(lokal)) return true;
    return modul.importe.some(
      (eintrag) => eintrag.lokal === lokal && !eintrag.name && trifft(module, eintrag.von, namen),
    );
  };
  return (
    anweisung.eingang ||
    anweisung.hilfe ||
    anweisung.bezuege.some(ueberBezug) ||
    anweisung.nachgeladen.some(({ von, namen }) => trifft(module, von, namen))
  );
}

function exportBetroffen(module, modul, eintrag) {
  if (eintrag.lokal) return modul.stand.lokal.has(eintrag.lokal) ? [eintrag.als] : [];
  if (eintrag.stern) return [...(module.get(eintrag.stern)?.stand.exporte ?? [])];
  return trifft(module, eintrag.von, eintrag.name && [eintrag.name]) ? [eintrag.als] : [];
}

function fortschreiben(module, modul) {
  const { stand } = modul;
  const importiert = modul.importe.filter(({ von, name }) => name && trifft(module, von, [name]));
  const betroffen = modul.anweisungen.filter((anweisung) => nutztAnweisung(module, modul, anweisung));
  const beimLaden =
    modul.kopf.some((anweisung) => anweisung.eingang) ||
    betroffen.some((anweisung) => anweisung.beimLaden) ||
    modul.geladen.some((von) => module.get(von)?.stand.beimLaden);
  const lokal = [...importiert.map((eintrag) => eintrag.lokal), ...betroffen.flatMap((a) => a.deklariert)];
  for (const name of lokal) stand.lokal.add(name);
  for (const name of modul.exporte.flatMap((eintrag) => exportBetroffen(module, modul, eintrag))) {
    stand.exporte.add(name);
  }
  stand.beimLaden ||= beimLaden;
  stand.nutzt ||=
    beimLaden || importiert.length > 0 || betroffen.length > 0 || modul.kopf.some((anweisung) => anweisung.hilfe);
}

const groesse = (module) =>
  [...module.values()]
    .map(({ stand }) => stand.lokal.size + stand.exporte.size + Number(stand.beimLaden) + Number(stand.nutzt))
    .reduce((summe, wert) => summe + wert, 0);

function nutzerModule(dateien) {
  const module = new Map(
    [...dateien]
      .filter(([datei]) => CODE_ENDUNGEN.has(path.posix.extname(datei)) && !POSTGRES_HILFEN.has(datei))
      .map(([datei, quelle]) => [datei, modulLesen(datei, quelle)]),
  );
  let vorher;
  do {
    vorher = groesse(module);
    for (const modul of module.values()) fortschreiben(module, modul);
  } while (groesse(module) > vorher);
  return [...module].filter(([, { stand }]) => stand.nutzt).map(([datei]) => datei);
}

export function jsonNutzer(dateien) {
  const nennende = [...dateien].filter(([, quelle]) => nennt(quelle)).map(([datei]) => datei);
  return [...new Set([...nennende, ...nutzerModule(dateien)])].sort();
}

function dateienUnter(wurzel, ordner) {
  return readdirSync(path.join(wurzel, ordner), { withFileTypes: true }).flatMap((eintrag) => {
    const pfad = `${ordner}/${eintrag.name}`;
    if (eintrag.isDirectory()) return dateienUnter(wurzel, pfad);
    return [[pfad, readFileSync(path.join(wurzel, pfad), "utf8")]];
  });
}

export const testBestand = (wurzel) => new Map(dateienUnter(wurzel, "test"));

export const bestandslisten = (wurzel) =>
  new Map(
    dateienUnter(wurzel, LISTEN_ORDNER).map(([pfad, text]) => [path.posix.basename(pfad, LISTEN_ENDUNG), text]),
  );

function bereichVon(datei) {
  const teile = datei.split("/");
  return teile.length === PFADTEILE_IN_DER_WURZEL ? WURZEL_BEREICH : teile[1];
}

const bereichDerListe = (name) => name.split(".")[0];

function listeLesen(name, text) {
  const [kopf, ...zeilen] = text.split("\n").filter((zeile) => zeile !== "");
  const grenze = OBERGRENZE.exec(kopf ?? "")?.[1];
  if (grenze === undefined) return { fehler: [`${name}: erste Zeile muss obergrenze ZAHL sein`] };
  const doppelt = [...new Set(zeilen)].filter((datei) => zeilen.indexOf(datei) !== zeilen.lastIndexOf(datei));
  if (doppelt.length > 0) return { fehler: doppelt.map((datei) => `${name}: ${datei} steht doppelt in der Liste`) };
  return { name, zeilen, grenze: Number(grenze) };
}

function inMehrerenTeillisten(bereich, gelesen) {
  const alle = gelesen.flatMap(({ zeilen }) => zeilen);
  return [...new Set(alle)]
    .filter((datei) => alle.indexOf(datei) !== alle.lastIndexOf(datei))
    .map((datei) => `${bereich}: ${datei} steht in mehr als einer Teilliste`);
}

function befundeImBereich(bereich, nutzer, teile) {
  const gelesen = teile.map(([name, text]) => listeLesen(name, text));
  const fehler = gelesen.flatMap((liste) => liste.fehler ?? []);
  if (fehler.length > 0) return fehler;
  const mehrfach = inMehrerenTeillisten(bereich, gelesen);
  if (mehrfach.length > 0) return mehrfach;
  const gelistet = new Set(gelesen.flatMap(({ zeilen }) => zeilen));
  const neu = nutzer.filter((datei) => !gelistet.has(datei)).map((datei) =>
    `${bereich}: ${datei} nutzt den JSON-Speicher und steht nicht in der Bestandsliste; gegen Postgres schreiben (starteHermesAufPglite in test/pg-helpers.js)`,
  );
  const erledigt = gelesen.flatMap(({ name, zeilen }) => zeilen.filter((datei) => !nutzer.includes(datei)).map((datei) =>
    `${name}: ${datei} steht in der Liste, nutzt den JSON-Speicher dort aber nicht; Zeile streichen und Obergrenze senken`,
  ));
  if (neu.length > 0 || erledigt.length > 0) return [...neu, ...erledigt];
  return gelesen
    .filter(({ zeilen, grenze }) => zeilen.length !== grenze)
    .map(({ name, zeilen, grenze }) =>
      `${name}: ${zeilen.length} Zeilen, Obergrenze ${grenze}; beide muessen gleich sein und sinken nur`,
    );
}

export function ratschenBefunde(nutzer, listen) {
  const namen = [...listen.keys()].sort();
  const bereiche = [...new Set([...nutzer.map(bereichVon), ...namen.map(bereichDerListe)])].sort();
  return bereiche.flatMap((bereich) => {
    const teile = namen.filter((name) => bereichDerListe(name) === bereich).map((name) => [name, listen.get(name)]);
    if (!BEREICHE.has(bereich) && teile.length > 0) {
      return [`${bereich}: fuer diesen Bereich gibt es keine Bestandsliste`];
    }
    const eigene = nutzer.filter((datei) => bereichVon(datei) === bereich);
    return befundeImBereich(bereich, eigene, teile.length > 0 ? teile : [[bereich, "obergrenze 0"]]);
  });
}
