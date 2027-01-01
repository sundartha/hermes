import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, posix } from "node:path";
import tseslint from "typescript-eslint";

import { pfadInDerWurzel } from "./bestand.js";
import { festerText, knotenUnter, schluesselName, zugriffsName } from "./knoten.js";
import keinQuelltextAlsText from "./kein-quelltext-als-text.js";
import keineKommentare from "./keine-kommentare.js";
import modulweiteSammlung from "./modulweite-sammlung.js";
import { ANRUFENDE_WOERTER, ANRUF_FELDER, ANRUF_FELDER_MELDUNG } from "./anrufende.js";

const GEPRUEFTE_KNOTEN = ["Identifier", "PrivateIdentifier", "Literal", "TemplateElement"];

const WOERTER = new Map([
  ["eroeffnung-platzhalter", /\{\{\s*(eroeffnung|opening_line)\s*\}\}/],
  ["eroeffnung-schreiben", /^(first_message|opening_line)$/],
  ["offenlegung-lesen", /^disclosure$/],
  ["anrufsprache", /^localeFor$/],
  ...ANRUFENDE_WOERTER,
  ["telnyx-belegabruf", /(^|telnyx\.com)\/v2\/detail_records/],
  ["kein-anrufzeit-gate", /time_?zone|(^|\/)(time-context|nanp-area-codes)(\.[cm]?[jt]s)?$/i],
  ["trunk-beleg-felder", /^elInboundTrunk(ZugangFp|BelegtAt)$|el_inbound_trunk_(zugang_fp|belegt_at)/],
  ["anthropic-vokabular", /^(input_schema|cache_control|max_tokens|tool_choice)$/],
  ["keine-aufnahme", /recordingUrl|startRecording|StartRecording/],
  ["tote-wahlwege", /^(originateViaCallControl|originateAiAssistantCall)$/],
  ["sprachkosten-buchen", /^addVoiceUsageCostCents$/],
  ["anruf-starten", /^(originateCall|originateElevenLabsCall)$/],
  ["inbound-tarif", /^voiceTariffInboundCents$/],
  ["sprachkennung", /^(de-DE|en-US|fr-FR)$/],
  ["datumsformat", /^(toLocale\w*|toString|Intl)$/],
  ["zugangsdaten", /^credentials$/],
  ["oeffentliche-adresse", /^(PUBLIC_URL|publicUrl)$/],
  ["inbound-geheimnis", /^elevenLabsInbound$/],
  ["speicher-import", /src\/store/],
  ["hermes-tts-aufruf", /^synthesizeSpeechStream$/],
  ["tts-anbieterpfad", /v1\/text-to-speech/],
  ["el-override-schreiben", /^conversation_config_override$/],
  ["zustand-aktiv", /^active$/],
  ["sitzungssperre", /pg_advisory_(lock\(|unlock)/],
  ["anbieter-auflegen", /^(endCallViaCallControl|endCall)$/],
]);

function istAufgerufen(node) {
  const { parent } = node;
  if (parent.type === "CallExpression") return parent.callee === node;
  const istEigenschaft = parent.type === "MemberExpression" && parent.property === node;
  const aufruf = parent.parent;
  return istEigenschaft && !parent.computed && aufruf.type === "CallExpression" && aufruf.callee === parent;
}

function istSchluessel(node) {
  const { parent } = node;
  return parent.type === "Property" && parent.key === node && !parent.computed;
}

const WEITERGABEN = new Set(["ImportSpecifier", "ExportSpecifier"]);
const TYP_ANGABEN = new Set(["TSTypeQuery", "TSPropertySignature", "TSMethodSignature"]);

function traegerDesNamens(node) {
  const { parent } = node;
  const istTeil = (parent.type === "MemberExpression" && parent.property === node) || (parent.type === "AssignmentPattern" && parent.left === node);
  return istTeil ? parent : node;
}

function bindetDenselbenNamen({ value }, node) {
  return knotenText(value.type === "AssignmentPattern" ? value.left : value) === knotenText(node);
}

function istDurchgereicht(node) {
  const { parent } = node;
  if (WEITERGABEN.has(parent.type)) return knotenText(parent.local) === knotenText(parent.imported ?? parent.exported);
  if (TYP_ANGABEN.has(parent.type)) return true;
  if (parent.type === "FunctionDeclaration") return parent.id === node;
  if (parent.type === "Property" && parent.key === node) return parent.parent.type === "ObjectExpression" || bindetDenselbenNamen(parent, node);
  const wert = traegerDesNamens(node);
  return wert.parent.type === "Property" && knotenText(wert.parent.key) === knotenText(node);
}

function istBenutzt(node) {
  return !istDurchgereicht(node);
}

function istZeichenkettenwert(node) {
  const { parent, type } = node;
  if (type === "TemplateElement") return parent.expressions?.length === 0;
  return type === "Literal" && !(parent.key === node && !parent.computed);
}

function istObjekteigenschaft(node) {
  const traeger = node.type === "TemplateElement" ? node.parent : node;
  const { parent } = traeger;
  const amObjekt = parent.type === "MemberExpression" && parent.property === traeger;
  const imMuster = parent.type === "Property" && parent.key === traeger && parent.parent.type === "ObjectPattern";
  return (amObjekt || imMuster) && (!parent.computed || node.type !== "Identifier");
}

const ART_PRUEFUNG = {
  aufruf: istAufgerufen,
  schluessel: istSchluessel,
  benutzung: istBenutzt,
  zeichenkette: istZeichenkettenwert,
  eigenschaft: istObjekteigenschaft,
};
const JEDE_ART = () => true;

const EINTRAG = {
  type: "object",
  properties: {
    name: { enum: [...WOERTER.keys()] },
    art: { enum: Object.keys(ART_PRUEFUNG) },
    nurIn: { type: "array", items: { type: "string" } },
    meldung: { type: "string" },
  },
  required: ["name", "nurIn", "meldung"],
  additionalProperties: false,
};

function knotenText(node) {
  if (node.type === "Literal") return node.value;
  return node.type === "TemplateElement" ? node.value.cooked : node.name;
}

function geltendeEintraege(context) {
  const datei = pfadInDerWurzel(context.cwd, context.filename);
  return context.options
    .filter(({ nurIn }) => !nurIn.includes(datei))
    .map((eintrag) => ({
      ...eintrag,
      ausdruck: WOERTER.get(eintrag.name),
      passtZurArt: ART_PRUEFUNG[eintrag.art] ?? JEDE_ART,
    }));
}

const wortNurIn = {
  meta: {
    type: "problem",
    schema: { type: "array", items: EINTRAG },
    messages: { wortNurIn: "{{name}}: {{meldung}}" },
  },
  create(context) {
    const eintraege = geltendeEintraege(context);
    const pruefen = (node) => {
      const text = knotenText(node);
      if (typeof text !== "string") return;
      for (const { ausdruck, passtZurArt, name, meldung } of eintraege) {
        if (ausdruck.test(text) && passtZurArt(node))
          context.report({ node, messageId: "wortNurIn", data: { name, meldung } });
      }
    };
    return Object.fromEntries(GEPRUEFTE_KNOTEN.map((typ) => [typ, pruefen]));
  },
};

const ERLAUBTE_GRUND_NAMEN = new Set(["GATE_ERROR_GRUND", "grund"]);
const GRUND_SCHLUESSEL = "grund";

function istBenannterGrund(node) {
  if (node.type === "Identifier") return ERLAUBTE_GRUND_NAMEN.has(node.name);
  return node.type === "MemberExpression" && !node.computed && node.property.name === GRUND_SCHLUESSEL;
}

const TABELLEN_QUELLE = {
  datei: { type: "string" },
  tabelle: { type: "string" },
};

function geladeneTabelle(context, { datei, tabelle }) {
  const pfad = join(context.cwd, datei);
  if (!existsSync(pfad)) return undefined;
  return createRequire(join(context.cwd, "package.json"))(pfad)[tabelle];
}

function tabelleFehlt(context, { datei, tabelle }) {
  return {
    Program: (node) => context.report({ node, messageId: "tabelleFehlt", data: { datei, tabelle } }),
  };
}

const TABELLE_FEHLT = "{{tabelle}} aus {{datei}} lässt sich nicht laden; ohne die Tabelle prüft diese Regel nichts.";
const NEUE_KONFIGURATION =
  "Neue Konfiguration braucht drei Schritte: den Schlüssel in rawConfig und im passenden Namensraum von CONFIG_NAMESPACES in src/config.ts anlegen, die Variable in .env.example eintragen und render.yaml prüfen.";

function mitKonfigurationsSchritten(text) {
  return `${text} ${NEUE_KONFIGURATION}`;
}

function ablehnungsgrundPruefer(context, gruende) {
  const bekannt = new Set(gruende);
  return (node) => {
    if (node === undefined) return;
    if (node.type !== "Literal") {
      if (!istBenannterGrund(node)) context.report({ node, messageId: "unbenannt" });
      return;
    }
    if (!bekannt.has(node.value))
      context.report({ node, messageId: "unbekannt", data: { grund: node.value } });
  };
}

const ablehnungsgruende = {
  meta: {
    type: "problem",
    schema: [
      {
        type: "object",
        properties: { ...TABELLEN_QUELLE, sprache: { type: "string" } },
        required: ["datei", "tabelle", "sprache"],
        additionalProperties: false,
      },
    ],
    messages: {
      tabelleFehlt: TABELLE_FEHLT,
      unbekannt:
        "Ablehnungsgrund „{{grund}}“ fehlt in MCP_DENIAL_TEXTS (src/i18n/mcp-denial-texts.ts). Jeder Grund braucht in jeder Sprache einen neutralen Text.",
      unbenannt:
        "Ablehnungsgrund nur als Zeichenkette, als GATE_ERROR_GRUND, als grund oder als <wert>.grund angeben, damit jeder Grund einen Tabelleneintrag hat. Schreib den Grund als Zeichenkette (z. B. \"kyc\") oder nimm den Wert aus GATE_ERROR_GRUND.",
      tot: "Tabelleneintrag „{{grund}}“ in MCP_DENIAL_TEXTS wird in dieser Datei nie als Grund vergeben; streichen oder vergeben.",
    },
  },
  create(context) {
    const [einstellung] = context.options;
    const texte = geladeneTabelle(context, einstellung)?.[einstellung.sprache];
    if (texte === undefined) return tabelleFehlt(context, einstellung);
    const gruende = Object.keys(texte);
    const vergeben = new Set();
    const pruefen = ablehnungsgrundPruefer(context, gruende);
    const merken = (node) => {
      if (node?.type === "Literal") vergeben.add(node.value);
      pruefen(node);
    };
    return {
      [`ObjectExpression > Property[key.name="${GRUND_SCHLUESSEL}"][computed=false]`]: (node) =>
        merken(node.value),
      'CallExpression[callee.name="denialAudit"]': (node) => merken(node.arguments[0]),
      'VariableDeclarator[id.name="GATE_ERROR_GRUND"]': (node) => merken(node.init),
      "Program:exit": (node) => {
        for (const grund of gruende.filter((eintrag) => !vergeben.has(eintrag)))
          context.report({ node, messageId: "tot", data: { grund } });
      },
    };
  },
};

const TEXT_SUCHE = new Set(["includes", "match", "indexOf", "search", "startsWith", "endsWith"]);
const MELDUNGS_NAME = /(message|Message|msg|Msg)$/;
const FEHLER_NAME = /[Ee]rr/;

function letzterName(node) {
  if (node.type === "Identifier") return node.name;
  const benannt = node.type === "MemberExpression" && !node.computed;
  return benannt ? node.property.name : undefined;
}

function hatName(node, muster) {
  const name = letzterName(node);
  return name !== undefined && muster.test(name);
}

function istFehlerAlsText(node) {
  if (node.type !== "CallExpression") return false;
  const { callee } = node;
  if (callee.type === "Identifier" && callee.name === "String")
    return node.arguments.length === 1 && hatName(node.arguments[0], FEHLER_NAME);
  const toString = callee.type === "MemberExpression" && letzterName(callee) === "toString";
  return toString && node.arguments.length === 0 && hatName(callee.object, FEHLER_NAME);
}

function ohneArgumentAufgerufen(node) {
  return node.type === "CallExpression" && node.arguments.length === 0 && node.callee.type === "MemberExpression";
}

function istMeldungsText(empfaenger) {
  let node = empfaenger;
  while (node !== undefined) {
    if (node.type === "ChainExpression") node = node.expression;
    else if (hatName(node, MELDUNGS_NAME) || istFehlerAlsText(node)) return true;
    else node = ohneArgumentAufgerufen(node) ? node.callee.object : undefined;
  }
  return false;
}

const AUSNAHME = {
  type: "object",
  properties: { datei: { type: "string" }, grund: { type: "string", minLength: 1 } },
  required: ["datei", "grund"],
  additionalProperties: false,
};

const keineSteuerungUeberMeldung = {
  meta: {
    type: "problem",
    schema: { type: "array", items: AUSNAHME },
    messages: {
      steuerung:
        "Keine Entscheidung über den Text einer Fehlermeldung (GP-P1): das getypte Feld lesen, zum Beispiel err.providerDecline, statt {{suche}} auf einer Meldung.",
    },
  },
  create(context) {
    const datei = pfadInDerWurzel(context.cwd, context.filename);
    if (context.options.some((ausnahme) => ausnahme.datei === datei)) return {};
    return {
      "CallExpression > MemberExpression[computed=false]": (node) => {
        const suche = node.property.name;
        const aufgerufen = node.parent.callee === node;
        if (aufgerufen && TEXT_SUCHE.has(suche) && istMeldungsText(node.object))
          context.report({ node, messageId: "steuerung", data: { suche } });
      },
    };
  },
};

const ersterImport = {
  meta: {
    type: "problem",
    schema: [
      {
        type: "object",
        properties: { quelle: { type: "string" } },
        required: ["quelle"],
        additionalProperties: false,
      },
    ],
    messages: {
      ersterImport:
        "Der erste Import dieser Datei muss „{{quelle}}“ sein, damit die Prozess-Wächter stehen, bevor irgendein anderes Modul geladen wird.",
    },
  },
  create(context) {
    const { quelle } = context.options[0];
    return {
      Program(node) {
        const erster = node.body.find((anweisung) => anweisung.type === "ImportDeclaration");
        if (erster?.source.value !== quelle)
          context.report({ node: erster ?? node, messageId: "ersterImport", data: { quelle } });
      },
    };
  },
};

function blattName(namensraumZugriff) {
  const { parent } = namensraumZugriff;
  const istBlatt = parent.type === "MemberExpression" && parent.object === namensraumZugriff;
  return istBlatt && !parent.computed ? parent.property.name : undefined;
}

function konfigBefund({ namensraeume, gruppen, blattPflicht = true }, namensraum, blatt) {
  if (gruppen.includes(namensraum)) return undefined;
  if (!Object.hasOwn(namensraeume, namensraum)) return "keinNamensraum";
  if (blatt === undefined) return blattPflicht ? "ohneBlatt" : undefined;
  return namensraeume[namensraum].includes(blatt) ? undefined : "unbekanntesBlatt";
}

const configPfade = {
  meta: {
    type: "problem",
    schema: [
      {
        type: "object",
        properties: {
          ...TABELLEN_QUELLE,
          gruppen: { type: "array", items: { type: "string" } },
          blattPflicht: { type: "boolean" },
        },
        required: ["datei", "tabelle", "gruppen"],
        additionalProperties: false,
      },
    ],
    messages: {
      tabelleFehlt: TABELLE_FEHLT,
      keinNamensraum: mitKonfigurationsSchritten("config.{{namensraum}} ist kein Namensraum aus CONFIG_NAMESPACES in src/config.ts. Lies den Wert über einen vorhandenen Namensraum."),
      ohneBlatt: "config.{{namensraum}} ohne Blatt; erwartet ist config.{{namensraum}}.<wert>. Lies einen einzelnen Wert aus dem Namensraum in src/config.ts.",
      unbekanntesBlatt: mitKonfigurationsSchritten("config.{{namensraum}}.{{blatt}} steht nicht in CONFIG_NAMESPACES in src/config.ts. Nimm einen vorhandenen Schlüssel aus dem Namensraum {{namensraum}}."),
    },
  },
  create(context) {
    const [einstellung] = context.options;
    const namensraeume = geladeneTabelle(context, einstellung);
    if (namensraeume === undefined) return tabelleFehlt(context, einstellung);
    const pruefung = { ...einstellung, namensraeume };
    return {
      'MemberExpression[object.type="Identifier"][object.name="config"][computed=false]': (node) => {
        const namensraum = node.property.name;
        const blatt = blattName(node);
        const messageId = konfigBefund(pruefung, namensraum, blatt);
        if (messageId !== undefined) context.report({ node, messageId, data: { namensraum, blatt } });
      },
    };
  },
};

const SPEICHER = "store";
const KONFIG_NAMEN = new Set(["config", "cfg"]);
const EINSTELLUNGEN = { ecmaVersion: "latest", sourceType: "module", range: true };
const BAUM_SCHLUESSEL = tseslint.parser.parseForESLint("", EINSTELLUNGEN).visitorKeys;
const FEHLT =
  "{{name}} gibt es an diesem Speicher nicht, erlaubt sind die Namen aus {{quellen}}. Im Betrieb ist der hineingereichte Speicher der Namensraum von {{fassade}} samt den Datenbausteinen, der selbst importierte nur der Namensraum; Tests mit dem PG- oder JSON-Speicher bleiben grün, der Betrieb wirft einen TypeError. Trag {{name}} dort ein oder ruf einen vorhandenen Namen auf.";
const FEHLT_IN_FASSADE =
  "{{name}} aus {{datei}} fehlt in der Exportliste von {{fassade}}. Im Betrieb ist der Speicher der Namensraum dieser Fassade; Tests mit dem PG- oder JSON-Speicher bleiben grün, der Betrieb wirft einen TypeError. Trag {{name}} in die Exportliste von {{fassade}} ein.";
const UNBENANNT =
  "Dieser Zugriff auf den Speicher nennt keinen festen Namen (berechneter Schlüssel oder Rest); ob es ihn in der Exportliste von {{fassade}} gibt, lässt sich nicht prüfen, und ein fehlender Name wirft im Betrieb einen TypeError. Schreib den Namen aus.";
const UNLESBAR =
  "{{datei}} lässt sich nicht auswerten ({{grund}}); ohne ihre Namen prüft diese Regel den Speicher nicht. Schreib die Namen als einfache Exporte oder als Schlüssel eines zurückgegebenen Objekts aus.";

function nichtAuswertbar(grund) {
  throw new Error(grund);
}

function geleseneDatei(wurzel, datei) {
  const pfad = join(wurzel, datei);
  if (!existsSync(pfad)) nichtAuswertbar("Datei fehlt");
  try {
    return tseslint.parser.parseForESLint(readFileSync(pfad, "utf8"), EINSTELLUNGEN).ast;
  } catch {
    return nichtAuswertbar("Syntaxfehler");
  }
}

function musterName(eigenschaft) {
  if (eigenschaft.type !== "Property" || eigenschaft.computed) nichtAuswertbar("Rest oder berechneter Schlüssel");
  const ziel = eigenschaft.value.type === "AssignmentPattern" ? eigenschaft.value.left : eigenschaft.value;
  if (ziel.type !== "Identifier") nichtAuswertbar("verschachteltes Muster");
  return ziel.name;
}

function exportierteNamen(deklaration) {
  if (deklaration.type !== "VariableDeclaration") return [deklaration.id.name];
  return deklaration.declarations.flatMap(({ id }) => {
    if (id.type === "Identifier") return [id.name];
    if (id.type !== "ObjectPattern") nichtAuswertbar("verschachteltes Muster");
    return id.properties.map(musterName);
  });
}

function namenDerAussage(aussage) {
  if (aussage.type === "ExportAllDeclaration") nichtAuswertbar("export *");
  if (aussage.type !== "ExportNamedDeclaration" || aussage.exportKind === "type") return [];
  if (aussage.declaration) return exportierteNamen(aussage.declaration);
  return aussage.specifiers.map(({ exported }) => exported.name);
}

function exporteDerDatei(wurzel, datei) {
  return new Set(geleseneDatei(wurzel, datei).body.flatMap(namenDerAussage));
}

function funktionenDerDatei(baum) {
  const funktionen = new Map();
  for (const aussage of baum.body) {
    const deklaration = aussage.type === "ExportNamedDeclaration" ? aussage.declaration : aussage;
    if (deklaration?.type === "FunctionDeclaration") funktionen.set(deklaration.id.name, deklaration);
  }
  return funktionen;
}

const FUNKTIONS_KNOTEN = new Set(["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"]);

function rueckgabenIn(rumpf) {
  return knotenUnter(rumpf, BAUM_SCHLUESSEL, (knoten) => !FUNKTIONS_KNOTEN.has(knoten.type)).filter(
    (knoten) => knoten.type === "ReturnStatement",
  );
}

function rueckgabeObjekt(funktion) {
  const rueckgaben = rueckgabenIn(funktion.body);
  if (rueckgaben.length !== 1 || rueckgaben[0].argument?.type !== "ObjectExpression")
    nichtAuswertbar(`${funktion.id.name} gibt nicht genau ein Objekt zurück`);
  return rueckgaben[0].argument;
}

function aufgeloesterSpread(funktionen, ausdruck, offen) {
  const name = ausdruck.type === "CallExpression" ? ausdruck.callee.name : undefined;
  if (!funktionen.has(name) || offen.has(name)) nichtAuswertbar("Spread ohne Funktion dieser Datei");
  return objektSchluessel(funktionen, rueckgabeObjekt(funktionen.get(name)), new Set([...offen, name]));
}

function objektSchluessel(funktionen, objekt, offen) {
  return objekt.properties.flatMap((eigenschaft) => {
    if (eigenschaft.type === "SpreadElement") return aufgeloesterSpread(funktionen, eigenschaft.argument, offen);
    const name = schluesselName(eigenschaft);
    if (name === undefined) nichtAuswertbar("berechneter Schlüssel");
    return [String(name)];
  });
}

function methodenDerFabrik(wurzel, datei, fabrik) {
  const funktionen = funktionenDerDatei(geleseneDatei(wurzel, datei));
  if (!funktionen.has(fabrik)) nichtAuswertbar(`${fabrik} fehlt`);
  return objektSchluessel(funktionen, rueckgabeObjekt(funktionen.get(fabrik)), new Set([fabrik]));
}

function speicherNamen(wurzel, { datei, fabrik }) {
  return fabrik === undefined ? [...exporteDerDatei(wurzel, datei)] : methodenDerFabrik(wurzel, datei, fabrik);
}

function ausgewertet(datei, auswerten) {
  try {
    return { wert: auswerten() };
  } catch (fehler) {
    return { unlesbar: { datei, grund: fehler.message } };
  }
}

function istSpeicher(knoten) {
  if (knoten?.type !== "MemberExpression") return knoten?.name === SPEICHER;
  return zugriffsName(knoten) === SPEICHER && !KONFIG_NAMEN.has(knoten.object.name);
}

function istSelbstImportiert(context, { speicher, fassade }) {
  if (speicher.type !== "Identifier") return false;
  const eigenerPfad = pfadInDerWurzel(context.cwd, context.filename);
  for (let bereich = context.sourceCode.getScope(speicher); bereich; bereich = bereich.upper) {
    const variable = bereich.set.get(speicher.name);
    if (variable)
      return variable.defs.some(
        ({ node, parent }) =>
          node.type === "ImportNamespaceSpecifier" && posix.join(posix.dirname(eigenerPfad), parent.source.value) === fassade,
      );
  }
  return false;
}

function istAufbauAufruf(zugriff) {
  return zugriff.parent.type === "CallExpression" && zugriff.parent.callee === zugriff;
}

function speicherAbgleich(context, { fassade, speicher, exporte, aufbau }) {
  return (node) => {
    for (const quelle of speicher) {
      const { wert, unlesbar } = ausgewertet(quelle.datei, () => speicherNamen(context.cwd, quelle));
      if (unlesbar) context.report({ node, messageId: "unlesbar", data: unlesbar });
      for (const name of (wert ?? []).filter((eintrag) => !exporte.has(eintrag) && !aufbau.has(eintrag)))
        context.report({ node, messageId: "fehltInFassade", data: { name, datei: quelle.datei, fassade } });
    }
  };
}

const SPEICHER_QUELLE = {
  type: "object",
  properties: { datei: { type: "string" }, fabrik: { type: "string" } },
  required: ["datei"],
  additionalProperties: false,
};

const speicherFassade = {
  meta: {
    type: "problem",
    schema: [
      {
        type: "object",
        properties: {
          fassade: { type: "string" },
          speicher: { type: "array", items: SPEICHER_QUELLE },
          dazu: { type: "array", items: SPEICHER_QUELLE },
        },
        required: ["fassade", "speicher", "dazu"],
        additionalProperties: false,
      },
    ],
    messages: { fehlt: FEHLT, unbenannt: UNBENANNT, fehltInFassade: FEHLT_IN_FASSADE, unlesbar: UNLESBAR },
  },
  create(context) {
    const [{ fassade, speicher, dazu }] = context.options;
    const eingang = ausgewertet(fassade, () => exporteDerDatei(context.cwd, fassade));
    const ergaenzt = dazu.map((quelle) => ausgewertet(quelle.datei, () => speicherNamen(context.cwd, quelle)));
    const unlesbar = [eingang, ...ergaenzt].map((ergebnis) => ergebnis.unlesbar).filter(Boolean);
    if (unlesbar.length > 0)
      return {
        Program: (node) => {
          for (const data of unlesbar) context.report({ node, messageId: "unlesbar", data });
        },
      };
    const exporte = eingang.wert;
    const zusammengesetzt = new Set([...exporte, ...ergaenzt.flatMap(({ wert }) => wert)]);
    const inDerFassade = pfadInDerWurzel(context.cwd, context.filename) === fassade;
    const aufbau = new Set();
    const pruefen = (node, { name, speicher: zugriffAuf }) => {
      if (name === undefined) {
        context.report({ node, messageId: "unbenannt", data: { fassade } });
        return;
      }
      const nurFassade = inDerFassade || istSelbstImportiert(context, { speicher: zugriffAuf, fassade });
      const quellen = [fassade, ...(nurFassade ? [] : dazu.map(({ datei }) => datei))].join(", ");
      if (!(nurFassade ? exporte : zusammengesetzt).has(name))
        context.report({ node, messageId: "fehlt", data: { name, fassade, quellen } });
    };
    return {
      MemberExpression(node) {
        if (!istSpeicher(node.object)) return;
        const name = zugriffsName(node);
        if (inDerFassade && name !== undefined && istAufbauAufruf(node)) {
          aufbau.add(name);
          return;
        }
        pruefen(node, { name, speicher: node.object });
      },
      VariableDeclarator(node) {
        if (node.id.type !== "ObjectPattern" || !istSpeicher(node.init)) return;
        for (const eigenschaft of node.id.properties) pruefen(eigenschaft, { name: schluesselName(eigenschaft), speicher: node.init });
      },
      "Program:exit": inDerFassade ? speicherAbgleich(context, { fassade, speicher, exporte, aufbau }) : () => {},
    };
  },
};

const STATUS_MELDUNG =
  "Der Statuscode in res.status() kommt aus {{quelle}}: einen Namen wie HTTP_NOT_FOUND importieren oder antworteFehler nutzen, keine Zahl und keine eigene Zahlen-Konstante.";
const STATUS_KONSTANTE_MELDUNG =
  "Statuscodes wie {{name}} kommen aus {{quelle}}: den Namen von dort importieren, keine eigene HTTP_*-Zahlen-Konstante.";
const STATUS_NAME = /^HTTP_[A-Z0-9_]+$/;
const STATUS_ZWEIGE = { ConditionalExpression: ["consequent", "alternate"], LogicalExpression: ["left", "right"] };

function istZahl(knoten) {
  return knoten?.type === "Literal" && typeof knoten.value === "number";
}

function ohneTypHuelle(knoten) {
  let inhalt = knoten;
  while (inhalt?.type === "TSAsExpression" || inhalt?.type === "TSSatisfiesExpression") inhalt = inhalt.expression;
  return inhalt;
}

function istStatusZahl(knoten) {
  return istZahl(ohneTypHuelle(knoten));
}

function lokaleZahl(context, node, name) {
  for (let bereich = context.sourceCode.getScope(node); bereich; bereich = bereich.upper) {
    const variable = bereich.set.get(name);
    if (variable) return variable.defs.some((def) => def.type === "Variable" && istStatusZahl(def.node.init));
  }
  return false;
}

function statusAlsZahl(context, huelle) {
  const knoten = ohneTypHuelle(huelle);
  if (istZahl(knoten)) return true;
  if (knoten.type === "Identifier") return !STATUS_NAME.test(knoten.name) && lokaleZahl(context, knoten, knoten.name);
  return (STATUS_ZWEIGE[knoten.type] ?? []).some((zweig) => statusAlsZahl(context, knoten[zweig]));
}

const statusAusHttp = {
  meta: {
    type: "problem",
    schema: [
      {
        type: "object",
        properties: { quelle: { type: "string" } },
        required: ["quelle"],
        additionalProperties: false,
      },
    ],
    messages: { zahl: STATUS_MELDUNG, konstante: STATUS_KONSTANTE_MELDUNG },
  },
  create(context) {
    const [{ quelle }] = context.options;
    if (pfadInDerWurzel(context.cwd, context.filename) === quelle) return {};
    return {
      VariableDeclarator(node) {
        if (node.id.type === "Identifier" && STATUS_NAME.test(node.id.name) && istStatusZahl(node.init))
          context.report({ node, messageId: "konstante", data: { quelle, name: node.id.name } });
      },
      CallExpression(node) {
        const { callee, arguments: argumente } = node;
        const istStatus = callee.type === "MemberExpression" && !callee.computed && callee.property.name === "status";
        if (istStatus && argumente.length === 1 && statusAlsZahl(context, argumente[0]))
          context.report({ node: argumente[0], messageId: "zahl", data: { quelle } });
      },
    };
  },
};

const ZEIT_MELDUNG =
  "Zeiteinheiten in Millisekunden (MS_PER_SECOND, MS_PER_MINUTE, MS_PER_HOUR, MS_PER_DAY) kommen nur aus {{quelle}}: den Namen importieren, keine eigene Konstante und keine Rohzahl wie * 1000, 60_000, 3_600_000 oder 86_400_000.";
const ZEIT_NAME = /^MS_PER_(SECOND|MINUTE|HOUR|DAY)$/;
const ZEIT_SEKUNDE = 1000;
const ZEIT_MINUTE_IN_SEKUNDEN = 60;
const ZEIT_TAG_IN_STUNDEN = 24;
const ZEIT_MINUTE = ZEIT_MINUTE_IN_SEKUNDEN * ZEIT_SEKUNDE;
const ZEIT_STUNDE = ZEIT_MINUTE_IN_SEKUNDEN * ZEIT_MINUTE;
const ZEIT_TAG = ZEIT_TAG_IN_STUNDEN * ZEIT_STUNDE;
const ZEIT_ROHWERTE = new Set([ZEIT_MINUTE, ZEIT_STUNDE, ZEIT_TAG]);

function istZahlWert(knoten, wert) {
  return istZahl(knoten) && knoten.value === wert;
}

function istSekundenRechnung({ operator, left, right }) {
  if (operator === "*") return istZahlWert(left, ZEIT_SEKUNDE) || istZahlWert(right, ZEIT_SEKUNDE);
  return operator === "/" && istZahlWert(right, ZEIT_SEKUNDE);
}

const zeiteinheitenAusTimer = {
  meta: {
    type: "problem",
    schema: [
      {
        type: "object",
        properties: { quelle: { type: "string" } },
        required: ["quelle"],
        additionalProperties: false,
      },
    ],
    messages: { zeit: ZEIT_MELDUNG },
  },
  create(context) {
    const [{ quelle }] = context.options;
    if (pfadInDerWurzel(context.cwd, context.filename) === quelle) return {};
    const melde = (node) => context.report({ node, messageId: "zeit", data: { quelle } });
    return {
      VariableDeclarator(node) {
        if (node.id.type === "Identifier" && ZEIT_NAME.test(node.id.name)) melde(node.id);
      },
      BinaryExpression(node) {
        if (istSekundenRechnung(node)) melde(node);
      },
      Literal(node) {
        if (istZahl(node) && ZEIT_ROHWERTE.has(node.value)) melde(node);
      },
    };
  },
};

const MONAT_MELDUNG =
  "Monate verschieben und Monatsschlüssel bilden nur über {{quelle}} (yearMonthKey, monthStart, previousMonthStart, lastDayOfMonth, oneMonthBack): kein getUTCMonth() ± n, kein setUTCMonth und kein Date.UTC mit Monatsrechnung.";
const MONAT_ARGUMENT_MONAT = 1;

function istAufruf(knoten, name) {
  const aufruf = ohneKette(knoten);
  return aufruf.type === "CallExpression" && ohneKette(aufruf.callee).property?.name === name;
}

function istMonatsRechnung(knoten) {
  const ausdruck = ohneKette(knoten);
  if (ausdruck.type !== "BinaryExpression" || (ausdruck.operator !== "+" && ausdruck.operator !== "-")) return false;
  return istAufruf(ausdruck.left, "getUTCMonth") || istAufruf(ausdruck.right, "getUTCMonth");
}

function istDateUtcMitRechnung(knoten) {
  const { callee, arguments: argumente } = knoten;
  if (callee.type !== "MemberExpression" || callee.object.name !== "Date" || callee.property.name !== "UTC") return false;
  const monat = argumente[MONAT_ARGUMENT_MONAT];
  if (!monat) return false;
  if (istAufruf(monat, "getUTCMonth")) return true;
  if (monat.type !== "BinaryExpression" || istMonatsRechnung(monat)) return false;
  return monat.operator === "+" || monat.operator === "-";
}

const QUELLE_SCHEMA = {
  type: "object",
  properties: { quelle: { type: "string" } },
  required: ["quelle"],
  additionalProperties: false,
};

const monatsrechnungAusMonth = {
  meta: {
    type: "problem",
    schema: [QUELLE_SCHEMA],
    messages: { monat: MONAT_MELDUNG },
  },
  create(context) {
    const [{ quelle }] = context.options;
    const melde = (node) => context.report({ node, messageId: "monat", data: { quelle } });
    if (pfadInDerWurzel(context.cwd, context.filename) === quelle) return {};
    return {
      BinaryExpression(node) {
        if (istMonatsRechnung(node)) melde(node);
      },
      CallExpression(node) {
        if (istAufruf(node, "setUTCMonth") || istDateUtcMitRechnung(node)) melde(node);
      },
    };
  },
};

const EINGABE_MELDUNG =
  "Eingabe von außen (req.body, req.query, req.params) nicht mit typeof von Hand prüfen: mit einem zod-Schema über pruefeKoerper oder pruefeAbfrage aus src/utils/eingabe-pruefen.ts prüfen; Schemas für Routen stehen in src/routes/_validation oder neben der Route.";
const EINGABE_ANFRAGEN = new Set(["req", "request"]);
const EINGABE_TEILE = new Set(["body", "query", "params"]);
const EINGABE_TIEFE = 4;

function ohneKette(node) {
  return node.type === "ChainExpression" ? node.expression : node;
}

function wurzelUndErsterTeil(ausdruck) {
  let node = ohneKette(ausdruck);
  let erster;
  while (node.type === "MemberExpression") {
    erster = node;
    node = ohneKette(node.object);
  }
  return { wurzel: node, erster };
}

function istEingabeTeil(zugriff) {
  return zugriff !== undefined && EINGABE_TEILE.has(zugriffsName(zugriff));
}

function alternativen(node) {
  if (node.type === "LogicalExpression") return [node.left, node.right];
  if (node.type === "ConditionalExpression") return [node.consequent, node.alternate];
  return [];
}

function eingabeKommtVonAussen(context, ausdruck, tiefe) {
  if (tiefe > EINGABE_TIEFE) return false;
  const { wurzel, erster } = wurzelUndErsterTeil(ausdruck);
  const seiten = alternativen(wurzel);
  if (seiten.length > 0) return seiten.some((seite) => eingabeKommtVonAussen(context, seite, tiefe + 1));
  if (wurzel.type !== "Identifier") return false;
  if (EINGABE_ANFRAGEN.has(wurzel.name)) return istEingabeTeil(erster);
  return herkunftIstEingabe(context, wurzel, tiefe);
}

function aufrufeDerFunktion(context, funktion) {
  const traeger = funktion.type === "FunctionDeclaration" ? funktion : funktion.parent;
  const [variable] = context.sourceCode.getDeclaredVariables(traeger);
  return (variable?.references ?? [])
    .map(({ identifier }) => identifier.parent)
    .filter((eltern) => eltern.type === "CallExpression" && eltern.callee !== undefined);
}

function parameterBekommtEingabe(context, definition, tiefe) {
  const index = definition.node.params.indexOf(definition.name);
  if (index < 0) return false;
  return aufrufeDerFunktion(context, definition.node).some(
    (aufruf) => aufruf.arguments[index] !== undefined && eingabeKommtVonAussen(context, aufruf.arguments[index], tiefe + 1),
  );
}

function parameterIstEingabe(context, definition, tiefe) {
  return context.options[0]?.nutzlast === true || parameterBekommtEingabe(context, definition, tiefe);
}

function zerlegtAusAnfrage({ id, init }) {
  const anfrage = ohneKette(init);
  return id.type === "ObjectPattern" && anfrage.type === "Identifier" && EINGABE_ANFRAGEN.has(anfrage.name);
}

function variableIstEingabe(context, { id, init }, tiefe) {
  if (zerlegtAusAnfrage({ id, init }))
    return id.properties.some((teil) => EINGABE_TEILE.has(schluesselName(teil)));
  return eingabeKommtVonAussen(context, init, tiefe + 1);
}

function herkunftIstEingabe(context, bezeichner, tiefe) {
  const { references } = context.sourceCode.getScope(bezeichner);
  const [definition] = references.find(({ identifier }) => identifier === bezeichner)?.resolved?.defs ?? [];
  if (definition?.type === "Parameter") return parameterIstEingabe(context, definition, tiefe);
  if (definition?.type !== "Variable" || !definition.node.init) return false;
  return variableIstEingabe(context, definition.node, tiefe);
}

const eingabeNurMitSchema = {
  meta: {
    type: "problem",
    schema: [{ type: "object", properties: { nutzlast: { type: "boolean" } }, additionalProperties: false }],
    messages: { eingabe: EINGABE_MELDUNG },
  },
  create(context) {
    return {
      'UnaryExpression[operator="typeof"]': (node) => {
        if (eingabeKommtVonAussen(context, node.argument, 0)) context.report({ node, messageId: "eingabe" });
      },
    };
  },
};

const ERGEBNIS_MELDUNG =
  "Kein Objektliteral mit ok: false. Ein innerer Fehlschlag entsteht nur mit fehler(grund) aus {{quelle}} und hat den Typ Ergebnis<T, F>; der Aufrufer verengt mit ergebnis.ok.";

function istOkFalsch(eigenschaft) {
  const name = eigenschaft.computed ? festerText(eigenschaft.key) : schluesselName(eigenschaft);
  return name === "ok" && ohneTypHuelle(eigenschaft.value).value === false;
}

const ergebnisNurAusHelfer = {
  meta: {
    type: "problem",
    schema: [QUELLE_SCHEMA],
    messages: { frei: ERGEBNIS_MELDUNG },
  },
  create(context) {
    const [{ quelle }] = context.options;
    if (pfadInDerWurzel(context.cwd, context.filename) === quelle) return {};
    return {
      "ObjectExpression > Property": (node) => {
        if (istOkFalsch(node)) context.report({ node, messageId: "frei", data: { quelle } });
      },
    };
  },
};

function eigenschaftsName(knoten, berechnet) {
  return !berechnet && knoten.type === "Identifier" ? knoten.name : festerText(knoten);
}

function objektName(knoten) {
  if (knoten.type === "Identifier") return knoten.name;
  if (knoten.type === "MemberExpression") return eigenschaftsName(knoten.property, knoten.computed);
  return knoten.type === "NewExpression" && knoten.callee.type === "Identifier" ? knoten.callee.name : undefined;
}

function istObjectAssign({ callee }) {
  if (callee.type !== "MemberExpression" || callee.object.name !== "Object") return false;
  return eigenschaftsName(callee.property, callee.computed) === "assign";
}

function literalSchluessel(argument) {
  const literal = ohneTypHuelle(argument);
  if (literal.type !== "ObjectExpression") return [];
  return literal.properties
    .filter((eintrag) => eintrag.type === "Property")
    .map((eintrag) => eigenschaftsName(eintrag.key, eintrag.computed));
}

const ANRUF_FELDER_AUSNAHME = {
  type: "object",
  properties: { datei: { type: "string" }, objekt: { type: "string" }, begriff: { type: "string", minLength: 1 } },
  required: ["datei", "objekt", "begriff"],
  additionalProperties: false,
};

const anrufFelderNurIn = {
  meta: {
    type: "problem",
    schema: [
      {
        type: "object",
        properties: { eingang: { type: "string" }, ausnahmen: { type: "array", items: ANRUF_FELDER_AUSNAHME } },
        required: ["eingang", "ausnahmen"],
        additionalProperties: false,
      },
    ],
    messages: { feld: ANRUF_FELDER_MELDUNG },
  },
  create(context) {
    const [{ eingang, ausnahmen }] = context.options;
    const datei = pfadInDerWurzel(context.cwd, context.filename);
    if (datei === eingang) return {};
    const frei = new Set(ausnahmen.filter((paar) => paar.datei === datei).map((paar) => paar.objekt));
    const pruefen = (node, objekt, schluessel) => {
      const feld = schluessel.find((name) => ANRUF_FELDER.has(name));
      if (feld !== undefined && !frei.has(objektName(objekt)))
        context.report({ node, messageId: "feld", data: { feld, eingang } });
    };
    return {
      "AssignmentExpression > MemberExpression.left": (node) =>
        pruefen(node, node.object, [eigenschaftsName(node.property, node.computed)]),
      CallExpression(node) {
        if (istObjectAssign(node)) pruefen(node, node.arguments[0], node.arguments.flatMap(literalSchluessel));
      },
    };
  },
};

const MELDUNGS_DATEI = new URL("../../eslint-meldungen.json", import.meta.url);
const MELDUNGS_TABELLE = JSON.parse(readFileSync(MELDUNGS_DATEI, "utf8"));

const meldungen = {
  supportsAutofix: true,
  preprocess: (text) => [text],
  postprocess: (listen) =>
    listen.flat().map((meldung) => {
      const eintrag = meldung.ruleId ? MELDUNGS_TABELLE[meldung.ruleId] : undefined;
      return eintrag ? { ...meldung, message: `${meldung.message} Absicht: ${eintrag.absicht} Weg: ${eintrag.weg}` } : meldung;
    }),
};

const UHR_MELDUNG =
  "Uhr, Wecker und Frist nur über {{quelle}} (jetztMs, stelleWecker, stelleEchtenWecker, stelleTakt, fristSignal, schlafe): kein Date.now, new Date(), performance.now, process.hrtime, setTimeout, setInterval, AbortSignal.timeout und kein node:timers; steuereTestUhr ruft nur der Testcode.";
const UHR_WECKER = new Set(["setTimeout", "setInterval", "clearTimeout", "clearInterval"]);
const UHR_GLOBALE = new Set(["globalThis", "global", "window", "self"]);
const UHR_MEMBER = { Date: "now", performance: "now", process: "hrtime", AbortSignal: "timeout" };
const UHR_TEST_NAME = "steuereTestUhr";
const UHR_MODULE = /^(node:)?timers(\/promises)?$/;

function namensStelle({ parent }, node) {
  const { type } = parent;
  if (type === "ImportSpecifier" || type === "ExportSpecifier") return true;
  if (type === "MemberExpression") return parent.property === node && !parent.computed;
  return ["Property", "PropertyDefinition", "MethodDefinition", "TSPropertySignature"].includes(type)
    && parent.key === node && !parent.computed && !parent.shorthand;
}

function uhrObjekt(object) {
  if (object.type === "Identifier") return object.name;
  const global = object.type === "MemberExpression" && !object.computed
    && object.object.type === "Identifier" && UHR_GLOBALE.has(object.object.name);
  return global && object.property.type === "Identifier" ? object.property.name : null;
}

function memberName({ property, computed }) {
  if (!computed) return property.type === "Identifier" ? property.name : null;
  return property.type === "Literal" ? property.value : null;
}

function istUhrMember(node) {
  const name = memberName(node);
  if (UHR_MEMBER[uhrObjekt(node.object)] === name) return true;
  return node.object.type === "Identifier" && UHR_GLOBALE.has(node.object.name) && UHR_WECKER.has(name);
}

const UHR_MODULE_NAMEN = { process: "hrtime", perf_hooks: "performance" };

function uhrTypName({ left, right }) {
  if (left.type === "Identifier") return UHR_MEMBER[left.name] === right.name;
  return left.type === "TSQualifiedName" && left.left.type === "Identifier" && UHR_GLOBALE.has(left.left.name)
    && UHR_MEMBER[left.right.name] === right.name;
}

const uhrNurAusZeitquelle = {
  meta: { type: "problem", schema: [QUELLE_SCHEMA], messages: { uhr: UHR_MELDUNG } },
  create(context) {
    const [{ quelle }] = context.options;
    if (pfadInDerWurzel(context.cwd, context.filename) === quelle) return {};
    const melde = (node) => context.report({ node, messageId: "uhr", data: { quelle } });
    const pruefeModul = (node) => {
      if (typeof node.source?.value === "string" && UHR_MODULE.test(node.source.value)) melde(node.source);
    };
    return {
      MemberExpression(node) {
        if (istUhrMember(node) || (!node.computed && node.property.name === UHR_TEST_NAME)) melde(node);
      },
      VariableDeclarator(node) {
        if (node.id.type === "ObjectPattern" && node.init && uhrObjekt(node.init) in UHR_MEMBER) melde(node);
      },
      TSQualifiedName(node) {
        if (uhrTypName(node)) melde(node);
      },
      CallExpression(node) {
        if (uhrObjekt(node.callee) === "Date") melde(node);
      },
      ExportSpecifier(node) {
        if (node.local.name === UHR_TEST_NAME) melde(node);
      },
      NewExpression(node) {
        if (uhrObjekt(node.callee) === "Date" && node.arguments.length === 0) melde(node);
      },
      Identifier(node) {
        if (namensStelle(node, node)) return;
        if (UHR_WECKER.has(node.name) || node.name === UHR_TEST_NAME) melde(node);
      },
      ImportDeclaration(node) {
        pruefeModul(node);
        const modul = String(node.source.value).replace(/^node:/, "");
        const name = UHR_MODULE_NAMEN[modul];
        for (const spec of node.specifiers) {
          if (!name) break;
          if (spec.type !== "ImportSpecifier" || spec.imported.name === name) melde(spec);
        }
      },
      ImportExpression: pruefeModul,
    };
  },
};

export default {
  meta: { name: "hermes" },
  processors: { meldungen },
  rules: {
    "keine-kommentare": keineKommentare,
    "kein-quelltext-als-text": keinQuelltextAlsText,
    "modulweite-sammlung": modulweiteSammlung,
    "wort-nur-in": wortNurIn,
    ablehnungsgruende,
    "keine-steuerung-ueber-meldung": keineSteuerungUeberMeldung,
    "erster-import": ersterImport,
    "config-pfade": configPfade,
    "speicher-fassade": speicherFassade,
    "status-aus-http": statusAusHttp,
    "zeiteinheiten-aus-timer": zeiteinheitenAusTimer,
    "uhr-nur-aus-zeitquelle": uhrNurAusZeitquelle,
    "monatsrechnung-aus-month": monatsrechnungAusMonth,
    "eingabe-nur-mit-schema": eingabeNurMitSchema,
    "ergebnis-nur-aus-helfer": ergebnisNurAusHelfer,
    "anruf-felder-nur-in": anrufFelderNurIn,
  },
};
