import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { FEHLER, abbild, istEinfachesObjekt, kanonisch } from "./abdruck-wert.mjs";

const SPRACHEN = Object.freeze(["de", "fr", "en"]);

const MANDANT = "abdruck-mandant";
const EIGENE_NUMMER = "+15550001234";
const ANRUFER = "+15550009876";
const INHABER = "Abdruck Inhaberin";
const VORNAME = "Abdruck";
const ZEITZONE = "Europe/Berlin";
const ANRUF_ID = "abdruck-anruf";
const POLL_NIE_MS = 3_600_000;
const SCHREIBENDE_METHODE = /^(record|mark)[A-Z]/;

const ZIEL_JE_SPRACHE = Object.freeze({
  de: "+491737250000",
  fr: "+33612345678",
  en: "+447700900123",
});

const AUFTRAG = Object.freeze({
  goal: "Einen Beratungstermin in der kommenden Woche vereinbaren",
  constraints: "Keine Zusage über 50 Euro",
  context: {
    summary: "Rückruf zu einer Terminanfrage",
    recipient_relationship: "Praxis",
    desired_outcome: "fester Termin",
    key_facts: ["Kundennummer liegt vor", "vormittags bevorzugt"],
  },
  briefing: "Die Anfrage kam per E-Mail.",
  mandate: {
    decide_freely: "Uhrzeit frei wählen",
    fallback_order: "sonst einen Rückruf anbieten",
  },
});

const ZIELARTEN = Object.freeze(["fremd", "eigentuemer"]);
const ABDRUCK_ABSENDER = "abdruck-absender";
const CONSULT_STUFEN = Object.freeze(["consult-an", "consult-aus"]);

function stummeMethode(name) {
  return typeof name === "string" && SCHREIBENDE_METHODE.test(name) ? () => undefined : undefined;
}

function abdruckSpeicher() {
  const nummer = Object.freeze({
    e164: EIGENE_NUMMER,
    tenantId: MANDANT,
    status: "active",
    provider: "telnyx",
    providerAgentPhoneNumberId: ABDRUCK_ABSENDER,
  });
  const zustand = Object.freeze({
    tenants: [{ id: MANDANT }],
    settings: {},
    numbers: [nummer],
  });
  const grundlage = {
    tenantContext: () => ({ ownerName: INHABER, firstName: VORNAME }),
    tenantTimezone: () => ZEITZONE,
    load: () => zustand,
    numberRecordByE164: (e164) => (e164 === nummer.e164 ? nummer : null),
    resolveProfile: () => ({ allowConsult: true }),
    getCall: () => null,
  };
  return new Proxy(grundlage, {
    get: (ziel, name) => (name in ziel ? ziel[name] : stummeMethode(name)),
  });
}

function abdruckEinstellungen() {
  return {
    voice: {
      elevenLabsToolToken: "abdruck-werkzeug-geheimnis",
      elevenLabsOutbound: {
        apiKey: "abdruck-anbieter-zugang",
        agentId: "abdruck-agent",
        apiBase: "https://abdruck.invalid",
        resultPollMs: POLL_NIE_MS,
        environment: "production",
      },
    },
    telnyx: { telnyxElevenLabs: { voiceId: "abdruck-plattform-stimme" } },
  };
}

function ausgehenderAnruf({ ziel, sprache, eigentuemer }) {
  return {
    ...structuredClone(AUFTRAG),
    id: ANRUF_ID,
    tenantId: MANDANT,
    direction: "outbound",
    status: "active",
    from: EIGENE_NUMMER,
    to: ziel,
    ...(sprache ? { language: sprache } : {}),
    ...(eigentuemer ? { calleeIsOwner: true } : {}),
  };
}

function anrufstartFall({ sprache, zielart, consult }) {
  return {
    name: `anrufstart/${sprache}/${zielart}/${consult}`,
    consult: consult === "consult-an",
    anruf: ausgehenderAnruf({
      ziel: ZIEL_JE_SPRACHE[sprache],
      sprache,
      eigentuemer: zielart === "eigentuemer",
    }),
  };
}

const MISCHSPRACHE_FALL = Object.freeze({
  name: "anrufstart/de-nach-fr/fremd/consult-aus",
  consult: false,
  anruf: ausgehenderAnruf({ ziel: ZIEL_JE_SPRACHE.fr, sprache: null, eigentuemer: false }),
});

function anrufstartFaelle() {
  const faelle = SPRACHEN.flatMap((sprache) =>
    ZIELARTEN.flatMap((zielart) => CONSULT_STUFEN.map((consult) => anrufstartFall({ sprache, zielart, consult }))),
  );
  return [...faelle, MISCHSPRACHE_FALL];
}

function eingangsFaelle() {
  return SPRACHEN.flatMap((sprache) =>
    ZIELARTEN.map((anruferart) => ({
      name: `eingangsstart/${sprache}/${anruferart}`,
      anruf: {
        id: ANRUF_ID,
        tenantId: MANDANT,
        direction: "inbound",
        status: "active",
        from: ANRUFER,
        to: EIGENE_NUMMER,
        language: sprache,
        ...(anruferart === "eigentuemer" ? { callerIsOwner: true } : {}),
      },
    })),
  );
}

const JAVASCRIPT = ".js";
const TYPESCRIPT = ".ts";

function vorhandenerPfad(datei, wurzel) {
  if (!datei.endsWith(JAVASCRIPT)) return datei;
  const zwilling = datei.slice(0, -JAVASCRIPT.length) + TYPESCRIPT;
  const nurZwilling = !existsSync(new URL(datei, wurzel)) && existsSync(new URL(zwilling, wurzel));
  return nurZwilling ? zwilling : datei;
}

const FESTE_ZEIT = Date.parse("2026-01-15T09:30:00Z");
const HTTP_OK = 200;
const MASKE = "‹maskiert›";
const MASKIERTE_VARIABLEN = Object.freeze(["today"]);
const STUMME_KONSOLE = Object.freeze(["log", "info", "warn", "error", "debug", "trace"]);
const NICHT_GESPROCHEN = new Set(["mcp", "gates", "postCall", "newsletter"]);
const EXIT_AUFRUF = 2;
const ERSTES_ARGUMENT = 2;

const PFADE = Object.freeze({
  anrufstart: "src/elevenlabs/outbound.js",
  eingangsstart: "src/elevenlabs/inbound-initiation.js",
  prompts: "src/i18n/prompts",
  locales: "src/i18n/locales.js",
  vorlage: "elevenlabs/agent_configs/outbound-agent.template.json",
});

function uhrFestsetzen() {
  const EchtesDatum = Date;
  class FestesDatum extends EchtesDatum {
    constructor(...werte) {
      if (werte.length === 0) super(FESTE_ZEIT);
      else super(...werte);
    }

    static now() {
      return FESTE_ZEIT;
    }
  }
  globalThis.Date = FestesDatum;
}

function netzAttrappe() {
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ conversation_id: "abdruck-gespraech" }), {
      status: HTTP_OK,
      headers: { "content-type": "application/json" },
    });
}

function konsoleStumm() {
  for (const name of STUMME_KONSOLE) console[name] = () => undefined;
  process.on("unhandledRejection", () => undefined);
}

function modulAdresse(wurzel, pfad) {
  const ordner = pathToFileURL(join(wurzel, "/"));
  return new URL(vorhandenerPfad(pfad, ordner), ordner).href;
}

function maskiereHeute(wert) {
  if (Array.isArray(wert)) return wert.map(maskiereHeute);
  if (wert === null || typeof wert !== "object") return wert;
  return Object.fromEntries(
    Object.entries(wert).map(([schluessel, kind]) => {
      if (schluessel !== "dynamic_variables" || !istEinfachesObjekt(kind)) return [schluessel, maskiereHeute(kind)];
      const maskiert = { ...kind };
      for (const name of MASKIERTE_VARIABLEN) if (name in maskiert) maskiert[name] = MASKE;
      return [schluessel, maskiert];
    }),
  );
}

async function sicher(erzeugen) {
  try {
    return abbild(await erzeugen());
  } catch {
    return FEHLER;
  }
}

async function anrufstartTeile(wurzel) {
  const teile = {};
  for (const fall of anrufstartFaelle()) {
    teile[fall.name] = await sicher(async () => {
      const { makeElevenLabsOutbound } = await import(modulAdresse(wurzel, PFADE.anrufstart));
      const { initInhaltFor } = makeElevenLabsOutbound({
        store: abdruckSpeicher(),
        config: abdruckEinstellungen(),
        terminateAndBillCall: async () => undefined,
        billThunk: () => async () => undefined,
        finishCall: async () => undefined,
        consultAllowedForCall: () => fall.consult,
      });
      return maskiereHeute(initInhaltFor(fall.anruf));
    });
  }
  return teile;
}

async function eingangsTeile(wurzel) {
  const teile = {};
  for (const fall of eingangsFaelle()) {
    teile[fall.name] = await sicher(async () => {
      const { buildInitiationResponse } = await import(modulAdresse(wurzel, PFADE.eingangsstart));
      const antwort = buildInitiationResponse({
        store: abdruckSpeicher(),
        config: abdruckEinstellungen(),
        call: fall.anruf,
        jetzt: () => new Date(),
      });
      return maskiereHeute(antwort);
    });
  }
  return teile;
}

function exportTeile(praefix, modul, bekannt) {
  const teile = {};
  for (const [name, wert] of Object.entries(modul)) {
    const teil = `${praefix}/${name}`;
    if (wert !== null && typeof wert === "object") bekannt.set(wert, teil);
    if (!istEinfachesObjekt(wert)) {
      teile[teil] = abbild(wert);
      continue;
    }
    for (const [schluessel, kind] of Object.entries(wert)) teile[`${teil}.${schluessel}`] = abbild(kind);
  }
  return teile;
}

async function promptTeile(wurzel) {
  const bekannt = new Map();
  let dateien;
  try {
    dateien = readdirSync(join(wurzel, PFADE.prompts)).filter((datei) => datei.endsWith(".js")).sort();
  } catch {
    return { teile: { prompts: FEHLER }, bekannt };
  }
  const teile = {};
  for (const datei of dateien) {
    const praefix = `prompts/${datei.slice(0, -".js".length)}`;
    try {
      const modul = await import(modulAdresse(wurzel, join(PFADE.prompts, datei)));
      Object.assign(teile, exportTeile(praefix, modul, bekannt));
    } catch {
      teile[praefix] = FEHLER;
    }
  }
  return { teile, bekannt };
}

function katalogAufrufe(funktion, katalog) {
  return Object.fromEntries(
    katalog.map((eintrag) => {
      try {
        return [eintrag, abbild(funktion(eintrag))];
      } catch {
        return [eintrag, { art: "wirft" }];
      }
    }),
  );
}

function buendelWert(wert, { bekannt, katalog }) {
  if (bekannt.has(wert)) return { art: "verweis", ziel: bekannt.get(wert) };
  if (typeof wert !== "function" || katalog.length === 0) return abbild(wert);
  return { ...abbild(wert), katalog: katalogAufrufe(wert, katalog) };
}

function stilKatalog(modul) {
  const katalog = modul.PERSONA_STYLE_IDS;
  return Array.isArray(katalog) ? katalog.filter((eintrag) => typeof eintrag === "string") : [];
}

function buendelTeile(sprache, buendel, kontext) {
  if (!istEinfachesObjekt(buendel)) return { [`locales/${sprache}`]: abbild(buendel) };
  const teile = {};
  for (const [schluessel, wert] of Object.entries(buendel)) {
    if (!NICHT_GESPROCHEN.has(schluessel)) teile[`locales/${sprache}.${schluessel}`] = buendelWert(wert, kontext);
  }
  return teile;
}

async function localeTeile(wurzel, bekannt) {
  try {
    const modul = await import(modulAdresse(wurzel, PFADE.locales));
    const { LOCALES } = modul;
    if (!istEinfachesObjekt(LOCALES)) return { locales: FEHLER };
    const kontext = { bekannt, katalog: stilKatalog(modul) };
    const teile = {};
    for (const [sprache, buendel] of Object.entries(LOCALES)) Object.assign(teile, buendelTeile(sprache, buendel, kontext));
    return teile;
  } catch {
    return { locales: FEHLER };
  }
}

function wertAnPfad(wurzel, pfad) {
  let aktuell = wurzel;
  for (const segment of String(pfad).split(".")) {
    if (aktuell === null || typeof aktuell !== "object" || !(segment in aktuell)) return { art: "fehlt" };
    aktuell = Reflect.get(aktuell, segment);
  }
  return aktuell;
}

function eintraegeVon(sammlung) {
  if (Array.isArray(sammlung)) return sammlung.filter((eintrag) => typeof eintrag?.name === "string").map((eintrag) => [eintrag.name, eintrag]);
  if (sammlung === null || typeof sammlung !== "object") return [];
  return Object.entries(sammlung).filter(([name, inhalt]) => !name.startsWith("_") && inhalt !== null);
}

function besitzWert(vorlage, eintrag) {
  const werte = (Array.isArray(eintrag.vorlage) ? eintrag.vorlage : []).map((pfad) => wertAnPfad(vorlage, pfad));
  if (eintrag.art === "namen") return [...new Set(werte.flatMap((wert) => eintraegeVon(wert).map(([name]) => name)))].sort();
  if (eintrag.art === "texte") {
    return werte
      .flatMap(eintraegeVon)
      .map(([name, inhalt]) => [name, wertAnPfad(inhalt, eintrag.je_eintrag)])
      .sort(([links], [rechts]) => (links < rechts ? -1 : Number(links > rechts)));
  }
  return werte;
}

function vorlageTeile(wurzel) {
  try {
    const vorlage = JSON.parse(readFileSync(join(wurzel, PFADE.vorlage), "utf8"));
    const felder = vorlage?._besitz?.felder;
    if (!Array.isArray(felder)) return { vorlage: FEHLER };
    const teile = {};
    for (const eintrag of felder) teile[`vorlage/${eintrag?.feld}`] = abbild(besitzWert(vorlage, eintrag ?? {}));
    return teile;
  } catch {
    return { vorlage: FEHLER };
  }
}

async function abdruck(wurzel) {
  const { teile: prompts, bekannt } = await promptTeile(wurzel);
  return {
    ...prompts,
    ...(await localeTeile(wurzel, bekannt)),
    ...vorlageTeile(wurzel),
    ...(await anrufstartTeile(wurzel)),
    ...(await eingangsTeile(wurzel)),
  };
}

const [wurzel, ausgabe] = process.argv.slice(ERSTES_ARGUMENT);
if (!wurzel || !ausgabe) process.exit(EXIT_AUFRUF);
uhrFestsetzen();
netzAttrappe();
konsoleStumm();
writeFileSync(ausgabe, kanonisch(await abdruck(wurzel)));
process.exit(0);
