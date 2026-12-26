import { pfadInDerWurzel } from "./bestand.js";
import { alleKnoten, nachAnfang, schluesselName, zugriffsName } from "./knoten.js";

const MELDUNG_PRODUKT =
  "Anfrage nach außen nur über `anfrage(url, { fristMs })` aus src/utils/anfrage.ts: kein eigenes `fetch` und kein `http(s).request`, damit jede Anfrage eine benannte Antwortfrist hat.";
const MELDUNG_OHNE_FRIST_OPTION =
  "Aufruf von `anfrage` ohne `fristMs`: das zweite Argument ist ein Objekt-Literal mit `fristMs`, siehe src/utils/anfrage.ts; sonst wirft `AbortSignal.timeout(undefined)` erst im Betrieb.";
const ANFRAGE_DATEI = "src/utils/anfrage.ts";
const ANFRAGE = "anfrage";
const FRIST_OPTION = "fristMs";
const ANFRAGE_MODUL = /(^|\/)(anfrage|utils\/eingang)\.ts$/;
const FETCH = "fetch";
const HTTP_MODULE = new Set(["http", "node:http", "https", "node:https"]);
const HTTP_FUNKTIONEN = new Set(["request", "get"]);
const GLOBALE_HUELLEN = new Set(["globalThis", "global"]);
const ERSTES_ARGUMENT = 0;
const ZWEITES_ARGUMENT = 1;

function bindung(scope, name) {
  for (let aktuell = scope; aktuell !== null; aktuell = aktuell.upper) {
    const gefunden = aktuell.set.get(name);
    if (gefunden !== undefined) return gefunden;
  }
  return undefined;
}

function definitionen(scope, name) {
  return bindung(scope, name)?.defs ?? [];
}

function istGlobal(scope, name) {
  return definitionen(scope, name).length === 0;
}

function istGlobaleHuelle(scope, knoten) {
  return (
    knoten?.type === "Identifier" &&
    GLOBALE_HUELLEN.has(knoten.name) &&
    istGlobal(scope, knoten.name)
  );
}

function weistZu({ identifier }) {
  const { parent } = identifier;
  if (parent.type === "VariableDeclarator") return parent.id === identifier;
  return (
    (parent.type === "AssignmentExpression" || parent.type === "AssignmentPattern") &&
    parent.left === identifier
  );
}

function istAnfrageImport(definition) {
  if (definition.type !== "ImportBinding" || definition.node.type !== "ImportSpecifier") {
    return false;
  }
  const importiert = definition.node.imported;
  return (
    (importiert.name ?? importiert.value) === ANFRAGE &&
    ANFRAGE_MODUL.test(definition.parent.source.value)
  );
}

function istAnfrageBezug(scope, ausdruck, besucht = new Set()) {
  if (ausdruck.type !== "Identifier") return false;
  const variable = bindung(scope, ausdruck.name);
  if (variable === undefined || besucht.has(variable)) return false;
  besucht.add(variable);
  return (
    variable.defs.some(istAnfrageImport) ||
    variable.references.some(
      (zugriff) =>
        zugriff.isWrite() &&
        weistZu(zugriff) &&
        istAnfrageBezug(zugriff.from, zugriff.writeExpr, besucht),
    )
  );
}

function hatFristOption(optionen) {
  return (
    optionen?.type === "ObjectExpression" &&
    optionen.properties.some((eigenschaft) => schluesselName(eigenschaft) === FRIST_OPTION)
  );
}

export function anfragenOhneFristOption(sourceCode) {
  return alleKnoten(sourceCode)
    .filter(
      (knoten) =>
        knoten.type === "CallExpression" &&
        istAnfrageBezug(sourceCode.getScope(knoten), knoten.callee) &&
        !hatFristOption(knoten.arguments[ZWEITES_ARGUMENT]),
    )
    .sort(nachAnfang);
}

function ladtHttp(ausdruck) {
  const knoten = ausdruck?.type === "AwaitExpression" ? ausdruck.argument : ausdruck;
  if (knoten?.type === "ImportExpression") return HTTP_MODULE.has(knoten.source.value);
  const istRequire = knoten?.type === "CallExpression" && knoten.callee.name === "require";
  return istRequire && HTTP_MODULE.has(knoten.arguments[ERSTES_ARGUMENT]?.value);
}

function istHttpModul(definition) {
  if (definition.type === "ImportBinding") {
    const { type } = definition.node;
    const istModul = type === "ImportDefaultSpecifier" || type === "ImportNamespaceSpecifier";
    return istModul && HTTP_MODULE.has(definition.parent.source.value);
  }
  return (
    definition.type === "Variable" &&
    definition.node.id.type === "Identifier" &&
    ladtHttp(definition.node.init)
  );
}

function istHttpFunktion(definition) {
  if (definition.type === "ImportBinding") {
    const importiert = definition.node.imported;
    const name = importiert?.name ?? importiert?.value;
    return HTTP_FUNKTIONEN.has(name) && HTTP_MODULE.has(definition.parent.source.value);
  }
  const { node } = definition;
  if (definition.type !== "Variable" || node.id.type !== "ObjectPattern") return false;
  const eigenschaft = node.id.properties.find(
    ({ value }) => value?.type === "Identifier" && value.name === definition.name.name,
  );
  return (
    eigenschaft !== undefined &&
    HTTP_FUNKTIONEN.has(schluesselName(eigenschaft)) &&
    ladtHttp(node.init)
  );
}

function istHttpAufruf(scope, aufgerufen) {
  if (aufgerufen.type === "Identifier") {
    return definitionen(scope, aufgerufen.name).some(istHttpFunktion);
  }
  if (aufgerufen.type !== "MemberExpression" || !HTTP_FUNKTIONEN.has(zugriffsName(aufgerufen))) {
    return false;
  }
  const { object } = aufgerufen;
  if (object.type !== "Identifier") return ladtHttp(object);
  return definitionen(scope, object.name).some(istHttpModul);
}

function globaleFetchBezuege(sourceCode) {
  const { globalScope } = sourceCode.scopeManager;
  const bezuege = [
    ...(globalScope.set.get(FETCH)?.references ?? []),
    ...globalScope.through.filter(({ identifier }) => identifier.name === FETCH),
  ];
  return bezuege.map(({ identifier }) => identifier);
}

function entpacktFetch(sourceCode, knoten) {
  if (schluesselName(knoten) !== FETCH || knoten.parent.type !== "ObjectPattern") return false;
  const { parent } = knoten.parent;
  const quelle = parent.type === "VariableDeclarator" ? parent.init : parent.right;
  return istGlobaleHuelle(sourceCode.getScope(knoten), quelle);
}

function istFetchAufHuelle(sourceCode, knoten) {
  return (
    knoten.type === "MemberExpression" &&
    zugriffsName(knoten) === FETCH &&
    istGlobaleHuelle(sourceCode.getScope(knoten), knoten.object)
  );
}

function istHttpAnfrage(sourceCode, knoten) {
  return (
    knoten.type === "CallExpression" && istHttpAufruf(sourceCode.getScope(knoten), knoten.callee)
  );
}

export function anfragenAusserhalbDerEinenStelle(sourceCode) {
  const direkte = globaleFetchBezuege(sourceCode);
  const weitere = alleKnoten(sourceCode).filter(
    (knoten) =>
      istFetchAufHuelle(sourceCode, knoten) ||
      entpacktFetch(sourceCode, knoten) ||
      istHttpAnfrage(sourceCode, knoten),
  );
  return [...direkte, ...weitere].sort(nachAnfang);
}

export default {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      ohneFristImProdukt: MELDUNG_PRODUKT,
      ohneFristOption: MELDUNG_OHNE_FRIST_OPTION,
    },
  },
  create(context) {
    return {
      Program() {
        const { sourceCode } = context;
        const datei = pfadInDerWurzel(context.cwd, context.filename);
        if (datei === ANFRAGE_DATEI) return;
        for (const node of anfragenAusserhalbDerEinenStelle(sourceCode)) {
          context.report({ node, messageId: "ohneFristImProdukt" });
        }
        for (const node of anfragenOhneFristOption(sourceCode)) {
          context.report({ node, messageId: "ohneFristOption" });
        }
      },
    };
  },
};
