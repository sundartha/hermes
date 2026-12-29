import { csvEnv } from "../utils/eingang.ts";
import { preisAusEinstellung, type PreisAusEinstellung } from "./preise.ts";

const NUM_ENV_INTEGER_PATTERN = /^[+-]?\d+$/;
const NUM_ENV_DECIMAL_PATTERN = /^[+-]?(\d+(\.\d*)?|\.\d+)$/;

const SICHTBARES_ASCII_PATTERN = /^[!-~]*$/;

const ISO_INSTANT_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;

function parseIntegerEnv(trimmed: string): number | null {
  const parsed = parseInt(trimmed, 10);
  return NUM_ENV_INTEGER_PATTERN.test(trimmed) && Number.isFinite(parsed) ? parsed : null;
}

function parseDecimalEnv(trimmed: string): number | null {
  const parsed = parseFloat(trimmed);
  return NUM_ENV_DECIMAL_PATTERN.test(trimmed) && Number.isFinite(parsed) ? parsed : null;
}

function parseNumEnv(trimmed: string, integer: boolean): number | null {
  return integer ? parseIntegerEnv(trimmed) : parseDecimalEnv(trimmed);
}

function numEnvExpectation(integer: boolean, min: number | undefined): string {
  const art = integer ? "Ganzzahl" : "Zahl";
  return min === undefined ? art : `${art}, >= ${String(min)}`;
}

interface NumEnvOptionen {
  fallback?: number;
  min?: number;
  max?: number;
  integer?: boolean;
}

interface BoolEnvOptionen {
  fallback: boolean;
}

interface EnumEnvOptionen {
  allowed: readonly string[];
  fallback: string;
}

function numEnvMit(fehlerliste: string[]) {
  function numEnv(
    name: string,
    raw: string | undefined,
    optionen: NumEnvOptionen & { fallback: number },
  ): number;
  function numEnv(
    name: string,
    raw: string | undefined,
    optionen?: NumEnvOptionen,
  ): number | undefined;
  function numEnv(
    name: string,
    raw: string | undefined,
    { fallback, min, max, integer = true }: NumEnvOptionen = {},
  ): number | undefined {
    if (raw === undefined || raw === "") return fallback;
    const parsed = parseNumEnv(raw.trim(), integer);
    if (parsed === null) {
      fehlerliste.push(
        `${name}="${raw}" ist keine gueltige Zahl (erwartet: ${numEnvExpectation(integer, min)}).`,
      );
      return fallback;
    }
    if (min !== undefined && parsed < min) {
      fehlerliste.push(`${name}=${String(parsed)} unterschreitet das Minimum ${String(min)}.`);
      return fallback;
    }
    if (max !== undefined && parsed > max) return max;
    return parsed;
  }
  return numEnv;
}

function zahlenListeEnvMit(fehlerliste: string[], numEnv: ReturnType<typeof numEnvMit>) {
  return (name: string, raw: string, { min }: { min: number }): number[] => {
    if (raw === "") return [];
    const eintraege = raw.split(",").map((eintrag) => eintrag.trim());
    if (eintraege.includes("")) {
      fehlerliste.push(`${name}="${raw}" enthaelt einen leeren Eintrag (erwartet: ganze Zahlen, durch Komma getrennt).`);
      return [];
    }
    return eintraege.map((eintrag) => numEnv(name, eintrag, { min })).filter((zahl) => zahl !== undefined);
  };
}

interface PlaetzeEnvEingabe {
  plaetzeName: string;
  plaetzeRaw: string | undefined;
  plaetzeStandard: number;
  reserveName: string;
  reserveRaw: string | undefined;
  reserveStandard: number;
}

function plaetzeEnvMit(fehlerliste: string[], numEnv: ReturnType<typeof numEnvMit>) {
  return (eingabe: PlaetzeEnvEingabe): { plaetze: number; reserve: number } => {
    const plaetze = numEnv(eingabe.plaetzeName, eingabe.plaetzeRaw, {
      fallback: eingabe.plaetzeStandard,
      min: 1,
    });
    const reserve = numEnv(eingabe.reserveName, eingabe.reserveRaw, {
      fallback: eingabe.reserveStandard,
      min: 0,
    });
    if (reserve >= plaetze) {
      fehlerliste.push(
        `${eingabe.reserveName}=${String(reserve)} ist nicht kleiner als ${eingabe.plaetzeName}=${String(plaetze)} – so bekommt kein ausgehender Anruf einen Platz.`,
      );
    }
    return { plaetze, reserve };
  };
}

function boolEnvMit(fehlerliste: string[]) {
  return (name: string, raw: string | undefined, { fallback }: BoolEnvOptionen): boolean => {
    if (raw === undefined || raw === "") return fallback;
    const normalized = raw.trim().toLowerCase();
    if (normalized === "true") return true;
    if (normalized === "false") return false;
    fehlerliste.push(
      `${name}="${raw}" ist kein gueltiger Boolean (erwartet: "true" oder "false").`,
    );
    return fallback;
  };
}

function enumEnvMit(fehlerliste: string[]) {
  return (name: string, raw: string | undefined, { allowed, fallback }: EnumEnvOptionen): string => {
    if (raw === undefined || raw === "") return fallback;
    const trimmed = raw.trim();
    if (allowed.includes(trimmed)) return trimmed;
    fehlerliste.push(`${name}="${raw}" ist unbekannt (gueltig: ${allowed.join("|")}).`);
    return fallback;
  };
}

function parseAnbieterAdresse(trimmed: string): string | null {
  if (/[?#]/.test(trimmed) || !URL.canParse(trimmed)) return null;
  const { protocol, username, password, href } = new URL(trimmed);
  const erlaubt = ["http:", "https:"].includes(protocol) && username === "" && password === "";
  return erlaubt ? stripTrailingSlash(href) : null;
}

function adresseEnvMit(fehlerliste: string[]) {
  return (name: string, raw: string | undefined, { beispiel }: { beispiel: string }): string => {
    const trimmed = (raw ?? "").trim();
    if (trimmed === "") return "";
    const adresse = parseAnbieterAdresse(trimmed);
    if (adresse !== null) return adresse;
    fehlerliste.push(
      `${name} ist keine gueltige Adresse (erwartet: http oder https, ohne Zugangsdaten, "?" und "#", z.B. ${beispiel}).`,
    );
    return "";
  };
}

function parseJsonObjekt(text: string): Record<string, unknown> | null {
  try {
    const wert: unknown = JSON.parse(text);
    return typeof wert === "object" && wert !== null && !Array.isArray(wert) ? { ...wert } : null;
  } catch {
    return null;
  }
}

function jsonObjektEnvMit(fehlerliste: string[]) {
  return (name: string, raw: string | undefined): Record<string, unknown> => {
    const trimmed = (raw ?? "").trim();
    if (trimmed === "") return {};
    const objekt = parseJsonObjekt(trimmed);
    if (objekt !== null) return objekt;
    fehlerliste.push(`${name} ist kein gueltiges JSON-Objekt (erwartet z.B. {"feld":"wert"}).`);
    return {};
  };
}

function schluesselEnvMit(fehlerliste: string[]) {
  return (name: string, raw: string | undefined): string => {
    const schluessel = raw ?? "";
    if (!SICHTBARES_ASCII_PATTERN.test(schluessel))
      fehlerliste.push(
        `${name} enthaelt Leerzeichen, Zeilenumbrueche oder Zeichen ausserhalb von ASCII.`,
      );
    return schluessel;
  };
}

function isoInstantEnvMit(fehlerliste: string[]) {
  return (name: string, raw: string | undefined): string | null => {
    if (raw === undefined || raw === "") return null;
    const trimmed = raw.trim();
    const at = new Date(trimmed);
    if (!ISO_INSTANT_PATTERN.test(trimmed) || Number.isNaN(at.getTime())) {
      fehlerliste.push(
        `${name}="${raw}" ist kein gueltiger ISO-8601-Zeitpunkt mit Zone (erwartet z.B. 2026-08-04T00:00:00Z).`,
      );
      return null;
    }
    return at.toISOString();
  };
}

function stripTrailingSlash(url: string): string {
  return url.replace(/\/$/, "");
}

function textEnv(raw: string | undefined, standard: string): string {
  if (raw === undefined || raw === "") {
    return standard;
  }
  return raw;
}

function routeCentsEnvMit(fehlerliste: string[]) {
  return (name: string, raw: string | undefined, gueltigeRouten: readonly string[]): Record<string, number> => {
    const karte: Record<string, number> = {};
    for (const eintrag of csvEnv(raw)) {
      const trennIndex = eintrag.lastIndexOf(":");
      const profil = trennIndex === -1 ? "" : eintrag.slice(0, trennIndex);
      const cents = trennIndex === -1 ? null : parseNumEnv(eintrag.slice(trennIndex + 1), true);
      if (!gueltigeRouten.includes(profil) || cents === null || cents < 0) {
        fehlerliste.push(
          `${name}="${eintrag}" ist keine gueltige Karte profil:ganze-cent ` +
            `(gueltige Profile: ${gueltigeRouten.join("|")}).`,
        );
        continue;
      }
      karte[profil] = cents;
    }
    return karte;
  };
}

interface ModellpreisEintrag {
  modell: string;
  eingabe: number;
  ausgabe: number;
}

function parsePreis(text: string): number | null {
  const preis = parseNumEnv(text.trim(), false);
  return preis !== null && preis >= 0 ? preis : null;
}

function parseModellpreis(eintrag: string): ModellpreisEintrag | null {
  const [name, preise, ...weitereZuweisungen] = eintrag.split("=");
  const modell = name?.trim();
  if (!modell || preise === undefined || weitereZuweisungen.length > 0) return null;
  const [eingabe = null, ausgabe = null, ...weiterePreise] = preise.split("/").map(parsePreis);
  if (eingabe === null || ausgabe === null || weiterePreise.length > 0) return null;
  return { modell, eingabe, ausgabe };
}

function modellPreiseEnvMit(fehlerliste: string[]) {
  return (name: string, raw: string | undefined): Record<string, PreisAusEinstellung> => {
    const preise = new Map<string, PreisAusEinstellung>();
    for (const eintrag of csvEnv(raw)) {
      const gelesen = parseModellpreis(eintrag);
      if (gelesen === null) {
        fehlerliste.push(
          `${name}="${eintrag}" ist kein gueltiger Modellpreis (erwartet: Modell=Eingabe/Ausgabe ` +
            "in US-Dollar je Million Token, mehrere mit Komma getrennt, z.B. modell-a=0.10/0.30,modell-b=0.05/0.20).",
        );
        continue;
      }
      if (preise.has(gelesen.modell)) {
        fehlerliste.push(`${name} nennt das Modell "${gelesen.modell}" mehrfach (erwartet: ein Preis je Modell).`);
        continue;
      }
      preise.set(gelesen.modell, preisAusEinstellung(name, gelesen.eingabe, gelesen.ausgabe));
    }
    return Object.fromEntries(preise);
  };
}

interface UmgebungsHelfer {
  numEnv: ReturnType<typeof numEnvMit>;
  zahlenListeEnv: ReturnType<typeof zahlenListeEnvMit>;
  plaetzeEnv: ReturnType<typeof plaetzeEnvMit>;
  boolEnv: ReturnType<typeof boolEnvMit>;
  enumEnv: ReturnType<typeof enumEnvMit>;
  adresseEnv: ReturnType<typeof adresseEnvMit>;
  jsonObjektEnv: ReturnType<typeof jsonObjektEnvMit>;
  schluesselEnv: ReturnType<typeof schluesselEnvMit>;
  isoInstantEnv: ReturnType<typeof isoInstantEnvMit>;
  routeCentsEnv: ReturnType<typeof routeCentsEnvMit>;
  modellPreiseEnv: ReturnType<typeof modellPreiseEnvMit>;
  csvEnv: typeof csvEnv;
  textEnv: typeof textEnv;
  stripTrailingSlash: typeof stripTrailingSlash;
  detectProduction: () => boolean;
}

export function umgebungMit(
  fehlerliste: string[],
  env: { RENDER_EXTERNAL_URL?: string | undefined },
): UmgebungsHelfer {
  const numEnv = numEnvMit(fehlerliste);
  return {
    numEnv,
    zahlenListeEnv: zahlenListeEnvMit(fehlerliste, numEnv),
    plaetzeEnv: plaetzeEnvMit(fehlerliste, numEnv),
    boolEnv: boolEnvMit(fehlerliste),
    enumEnv: enumEnvMit(fehlerliste),
    adresseEnv: adresseEnvMit(fehlerliste),
    jsonObjektEnv: jsonObjektEnvMit(fehlerliste),
    schluesselEnv: schluesselEnvMit(fehlerliste),
    isoInstantEnv: isoInstantEnvMit(fehlerliste),
    routeCentsEnv: routeCentsEnvMit(fehlerliste),
    modellPreiseEnv: modellPreiseEnvMit(fehlerliste),
    csvEnv,
    textEnv,
    stripTrailingSlash,
    detectProduction: () => !!env.RENDER_EXTERNAL_URL,
  };
}
