import { readFileSync } from "node:fs";

import Ajv2020Modul from "ajv/dist/2020.js";
import formateModul from "ajv-formats";

const Ajv2020 = Ajv2020Modul.default ?? Ajv2020Modul;
const fuegeFormateHinzu = formateModul.default ?? formateModul;

const FASSUNGEN = new URL("./anbieter-beschreibungen/", import.meta.url);
const DOKUMENT_ID = "fassung";
const PLATZHALTER = /\{[^/{}]+\}/g;
const ADRESS_PLATZHALTER = /^\{([^/{}]+)\}$/;
const FORMATE = ["uuid", "date-time", "uri", "email"];
const UMLEITUNG = /^3\d\d$/;
const KOMBINATOREN = ["allOf", "anyOf", "oneOf"];
const BEDINGT = ["then", "else"];

export const ANBIETER = Object.freeze(["telnyx", "elevenlabs", "stripe", "workos", "exa", "brevo"]);
export const OAUTH_STANDARDS = "oauth-standards";
export const TELNYX_PORTAL = "telnyx-portal";

const escape = (teil) => String(teil).replaceAll("~", "~0").replaceAll("/", "~1");
export const zeigerVon = (teile) => teile.map((teil) => `/${escape(teil)}`).join("");

function nullbarAlsAnyOf(wert) {
  if (Array.isArray(wert)) return wert.map(nullbarAlsAnyOf);
  if (wert === null || typeof wert !== "object") return wert;
  const ergebnis = Object.fromEntries(
    Object.entries(wert).map(([schluessel, inhalt]) => [
      schluessel,
      schluessel === "enum" || schluessel === "const" ? inhalt : nullbarAlsAnyOf(inhalt),
    ]),
  );
  if (ergebnis.nullable !== true) return ergebnis;
  delete ergebnis.nullable;
  return { anyOf: [ergebnis, { type: "null" }] };
}

export function ladeFassung(name) {
  const dokument = JSON.parse(readFileSync(new URL(`${name}.json`, FASSUNGEN), "utf8"));
  return String(dokument.openapi ?? "").startsWith("3.0") ? nullbarAlsAnyOf(dokument) : dokument;
}

export function ladeFassungen() {
  return Object.fromEntries(ANBIETER.map((name) => [name, ladeFassung(name)]));
}

export function oauthFassung(discovery) {
  const standards = ladeFassung(OAUTH_STANDARDS);
  const pfade = Object.entries(standards.paths).map(([pfad, eintrag]) => {
    const feld = ADRESS_PLATZHALTER.exec(pfad)?.[1];
    if (!feld) return [pfad, eintrag];
    const adresse = discovery?.[feld];
    return [
      typeof adresse === "string" && URL.canParse(adresse) ? new URL(adresse).pathname : pfad,
      eintrag,
    ];
  });
  return { ...standards, paths: Object.fromEntries(pfade) };
}

const ohneNamen = (pfad) => pfad.replaceAll(PLATZHALTER, "{}");

export function findeOperation(fassung, methode, vorlage) {
  const basis = fassung.basisPfad ?? "";
  if (!vorlage.startsWith(basis)) return null;
  const gesucht = ohneNamen(vorlage.slice(basis.length));
  for (const [pfad, eintrag] of Object.entries(fassung.paths ?? {})) {
    const operation = eintrag?.[methode.toLowerCase()];
    if (operation && ohneNamen(pfad) === gesucht)
      return {
        pfad,
        methode: methode.toLowerCase(),
        operation,
        zeiger: ["paths", pfad, methode.toLowerCase()],
      };
  }
  return null;
}

export function pruefeAbdeckung(eintraege, { fassungen, ueberBibliothek }) {
  const befunde = [];
  for (const { dienst, methode, vorlage } of eintraege) {
    if (vorlage === "/status" || vorlage.startsWith("/ersatz/")) continue;
    if (ueberBibliothek.has(dienst)) continue;
    const kandidaten = fassungen[dienst];
    if (!kandidaten)
      befunde.push(
        `${dienst}: keine feste Fassung und keine Prüfung über die offizielle Bibliothek`,
      );
    else if (!kandidaten.some((fassung) => findeOperation(fassung, methode, vorlage)))
      befunde.push(`${dienst} ${methode} ${vorlage}: keine Operation in der Beschreibung`);
  }
  return befunde;
}

function aufloesen(fassung, wert, zeiger) {
  let aktuell = { wert, zeiger };
  const gesehen = new Set();
  while (aktuell.wert && typeof aktuell.wert.$ref === "string" && !gesehen.has(aktuell.wert.$ref)) {
    gesehen.add(aktuell.wert.$ref);
    const teile = zeigerTeile(aktuell.wert.$ref);
    aktuell = { wert: liesStelle(fassung, teile), zeiger: teile };
  }
  return aktuell;
}

function zeigerTeile(verweis) {
  const teile = verweis.replace(/^#\/?/, "").split("/");
  return teile
    .filter((teil) => teil !== "")
    .map((teil) => decodeURIComponent(teil).replaceAll("~1", "/").replaceAll("~0", "~"));
}

function liesStelle(dokument, teile) {
  let stelle = dokument;
  for (const teil of teile) stelle = stelle?.[teil];
  return stelle;
}

function erzeugeAjv(fassung) {
  const ajv = new Ajv2020({
    strict: false,
    allErrors: true,
    logger: false,
    validateSchema: false,
    formats: {},
  });
  fuegeFormateHinzu(ajv, FORMATE);
  ajv.addSchema(fassung, DOKUMENT_ID);
  return ajv;
}

const ajvJeFassung = new WeakMap();
const pruefer = (fassung) => {
  if (!ajvJeFassung.has(fassung))
    ajvJeFassung.set(fassung, { ajv: erzeugeAjv(fassung), uebersetzt: new Map() });
  return ajvJeFassung.get(fassung);
};

function befundeAusAjv(fehler, weg) {
  return (fehler ?? []).map((eintrag) => {
    const zeiger =
      eintrag.keyword === "required"
        ? `${eintrag.instancePath}/${escape(eintrag.params.missingProperty)}`
        : eintrag.instancePath;
    return { weg, zeiger: zeiger || "/", meldung: `${eintrag.keyword}: ${eintrag.message}` };
  });
}

const unterSchemas = (schema, art) =>
  Array.isArray(schema[art]) ? schema[art] : schema[art] ? [schema[art]] : [];

function zweige(fassung, schema, sammlung = { ergebnis: [], gesehen: new Set() }) {
  if (!schema || typeof schema !== "object" || sammlung.gesehen.has(schema))
    return sammlung.ergebnis;
  sammlung.gesehen.add(schema);
  if (typeof schema.$ref === "string")
    zweige(fassung, aufloesen(fassung, { $ref: schema.$ref }).wert, sammlung);
  for (const art of [...KOMBINATOREN, ...BEDINGT])
    for (const teil of unterSchemas(schema, art)) zweige(fassung, teil, sammlung);
  sammlung.ergebnis.push(schema);
  return sammlung.ergebnis;
}

const typen = (schema) =>
  Array.isArray(schema.type) ? schema.type : schema.type ? [schema.type] : null;
const passtZuArt = (schema, art) => {
  const liste = typen(schema);
  return liste === null || liste.includes(art);
};
const nurVerweis = (schema) =>
  typeof schema.$ref === "string" ||
  KOMBINATOREN.some((art) => schema[art]) ||
  BEDINGT.some((art) => schema[art]);
const zusatzErlaubt = (schema) =>
  schema.additionalProperties === true ||
  (typeof schema.additionalProperties === "object" && schema.additionalProperties !== null) ||
  Boolean(schema.patternProperties);
const offenesObjekt = (schema) =>
  !schema.properties &&
  schema.additionalProperties !== false &&
  !nurVerweis(schema) &&
  (typen(schema)?.includes("object") || Object.keys(schema).length === 0);
const kandidatenFuer = (lauf, schemas, art) =>
  schemas
    .flatMap((schema) => zweige(lauf.fassung, schema))
    .filter((schema) => passtZuArt(schema, art));

function fremdeInObjekt(lauf, schemas, { wert, teile }) {
  const kandidaten = kandidatenFuer(lauf, schemas, "object");
  if (kandidaten.length === 0) return;
  const offen = kandidaten.some((schema) => zusatzErlaubt(schema) || offenesObjekt(schema));
  const zusatz = kandidaten
    .map((schema) => schema.additionalProperties)
    .filter((schema) => schema && typeof schema === "object");
  for (const [name, inhalt] of Object.entries(wert)) {
    const unter = kandidaten.map((schema) => schema.properties?.[name]).filter(Boolean);
    if (unter.length === 0 && !offen)
      lauf.befunde.push({
        weg: lauf.weg,
        zeiger: zeigerVon([...teile, name]),
        meldung: "Feld steht nicht im Schema",
      });
    sucheFremde(lauf, unter.length > 0 ? unter : zusatz, { wert: inhalt, teile: [...teile, name] });
  }
}

function fremdeInListe(lauf, schemas, { wert, teile }) {
  const kandidaten = kandidatenFuer(lauf, schemas, "array");
  wert.forEach((eintrag, stelle) => {
    const unter = kandidaten
      .map((schema) => schema.prefixItems?.[stelle] ?? schema.items)
      .filter((schema) => schema && typeof schema === "object");
    sucheFremde(lauf, unter, { wert: eintrag, teile: [...teile, stelle] });
  });
}

function sucheFremde(lauf, schemas, stelle) {
  if (schemas.length === 0 || stelle.wert === null || typeof stelle.wert !== "object") return;
  if (Array.isArray(stelle.wert)) fremdeInListe(lauf, schemas, stelle);
  else fremdeInObjekt(lauf, schemas, stelle);
}

export function pruefeWert({ fassung, schemaTeile, wert, weg }) {
  const { ajv, uebersetzt } = pruefer(fassung);
  const zeiger = zeigerVon(schemaTeile);
  if (!uebersetzt.has(zeiger))
    uebersetzt.set(zeiger, ajv.compile({ $ref: `${DOKUMENT_ID}#${zeiger}` }));
  const pruefe = uebersetzt.get(zeiger);
  const befunde = pruefe(wert) ? [] : befundeAusAjv(pruefe.errors, weg);
  sucheFremde({ fassung, befunde, weg }, [liesStelle(fassung, schemaTeile)], { wert, teile: [] });
  const gesehen = new Set();
  return befunde.filter((befund) => {
    const schluessel = `${befund.zeiger} ${befund.meldung}`;
    if (gesehen.has(schluessel)) return false;
    gesehen.add(schluessel);
    return true;
  });
}

function findeAntwort(operation, status) {
  const antworten = operation.responses ?? {};
  const code = String(status);
  const schluessel =
    Object.keys(antworten).find((kandidat) => kandidat === code) ??
    Object.keys(antworten).find((kandidat) => kandidat.toUpperCase() === `${code[0]}XX`);
  return schluessel ? { schluessel, antwort: antworten[schluessel] } : null;
}

const istJson = (art) => art === "application/json" || art.endsWith("+json");
const passtArt = (beschrieben, art) =>
  beschrieben === art ||
  beschrieben === "*/*" ||
  (beschrieben.endsWith("/*") && art.startsWith(beschrieben.slice(0, -1)));

function pruefeKopf({ fassung, beschreibung, kopf, status, weg, teile }) {
  const befunde = [];
  if (!UMLEITUNG.test(String(status)) || !beschreibung.headers?.location) return befunde;
  const ort = kopf.get("location");
  if (!ort)
    return [{ weg, zeiger: "kopf:location", meldung: `Status ${status}: Kopf location fehlt` }];
  const definition = aufloesen(fassung, beschreibung.headers.location, [
    ...teile,
    "headers",
    "location",
  ]);
  if (definition.wert?.schema)
    befunde.push(
      ...pruefeWert({ fassung, schemaTeile: [...definition.zeiger, "schema"], wert: ort, weg }).map(
        (befund) => ({ ...befund, zeiger: "kopf:location" }),
      ),
    );
  if (definition.wert?.abfrage && URL.canParse(ort)) {
    const abfrage = Object.fromEntries(new URL(ort).searchParams);
    befunde.push(
      ...pruefeWert({
        fassung,
        schemaTeile: [...definition.zeiger, "abfrage"],
        wert: abfrage,
        weg,
      }).map((befund) => ({ ...befund, zeiger: `kopf:location?${befund.zeiger}` })),
    );
  }
  return befunde;
}

const KEIN_JSON = Symbol("kein JSON");

function jsonOderNichts(text) {
  try {
    return JSON.parse(text);
  } catch {
    return KEIN_JSON;
  }
}

function pruefeKoerper({ fassung, beschreibung, teile, art, text, weg }) {
  const arten = Object.keys(beschreibung.content ?? {});
  if (arten.length === 0)
    return text.length === 0
      ? []
      : [{ weg, zeiger: "/", meldung: "Körper vorhanden, obwohl die Beschreibung keinen nennt" }];
  const beschrieben = arten.find((kandidat) => passtArt(kandidat, art));
  if (!beschrieben)
    return [
      {
        weg,
        zeiger: "kopf:content-type",
        meldung: `Inhaltstyp ${art || "(keiner)"} steht nicht in der Beschreibung (${arten.join(", ")})`,
      },
    ];
  if (!istJson(art))
    return text.length > 0 ? [] : [{ weg, zeiger: "/", meldung: `Körper mit ${art} ist leer` }];
  return pruefeJson({
    fassung,
    schemaTeile: [...teile, "content", beschrieben, "schema"],
    text,
    weg,
    mitSchema: Boolean(beschreibung.content[beschrieben]?.schema),
  });
}

function pruefeJson({ fassung, schemaTeile, text, weg, mitSchema }) {
  const wert = jsonOderNichts(text);
  if (wert === KEIN_JSON) return [{ weg, zeiger: "/", meldung: "Körper ist kein JSON" }];
  return mitSchema ? pruefeWert({ fassung, schemaTeile, wert, weg }) : [];
}

function inhaltstypVon(kopf) {
  const [art] = (kopf.get("content-type") ?? "").split(";");
  return art.trim().toLowerCase();
}

export function pruefeAntwort({ fassung, methode, vorlage, status, kopf, text }) {
  const weg = `${methode} ${vorlage}`;
  const gefunden = findeOperation(fassung, methode, vorlage);
  if (!gefunden) return [{ weg, zeiger: "/", meldung: "keine Operation in der Beschreibung" }];
  const treffer = findeAntwort(gefunden.operation, status);
  if (!treffer)
    return [
      {
        weg,
        zeiger: "status",
        meldung: `Status ${status} steht nicht unter responses (${Object.keys(gefunden.operation.responses ?? {}).join(", ")})`,
      },
    ];
  const { wert: beschreibung, zeiger: teile } = aufloesen(fassung, treffer.antwort, [
    ...gefunden.zeiger,
    "responses",
    treffer.schluessel,
  ]);
  const art = inhaltstypVon(kopf);
  return [
    ...pruefeKopf({ fassung, beschreibung, kopf, status, weg, teile }),
    ...pruefeKoerper({ fassung, beschreibung, teile, art, text, weg }),
  ];
}

export async function antwortVon(antwort) {
  return { status: antwort.status, kopf: antwort.headers, text: await antwort.text() };
}

const alsZeile = (befund) =>
  typeof befund === "string" ? befund : `${befund.weg} ${befund.zeiger}: ${befund.meldung}`;
export const beschreibeBefunde = (befunde) => befunde.map(alsZeile).join("\n");
