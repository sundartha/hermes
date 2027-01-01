import { z } from "zod";
import { LOCALES, EROEFFNUNG_VARIANTE, PLACEHOLDER_OPENER, inboundEroeffnungDefekte, begruessungAus } from "../i18n/eingang.ts";
import { anrufStart, type AnrufStart, type GespeicherterAnruf, type Kundenkontext } from "../begriffe/eingang.ts";
import { inboundElLocaleOf } from "./call-locale.ts";
import { callTimeContext } from "./time-context.ts";
import { gespraechslage } from "./gespraechslage.ts";
import {
  OVERRIDE_ALL_LEAF_PATHS,
  OVERRIDE_FIRST_MESSAGE_LEAF_PATHS,
  isPlainObject,
  overrideLeafPaths,
  overrideValueAtPath,
  verboteneOverridePfade,
} from "./eroeffnungs-waechter.ts";
import { auftraggeberAusdruck } from "./auftragstexte.ts";
import { dynamicVariables } from "./outbound.js";
import { EL_CALL_BINDING_SIP_HEADER } from "./inbound-sip-uri.ts";
import { tenantToolToken } from "./tenant-tool-token.ts";
import { agentTtsModell } from "./agent-stimme.ts";
import { KLAMMER_IM_SPRECHTEXT, klammerOhneTags } from "./sprechtext.ts";

export { EL_CALL_BINDING_SIP_HEADER };
export interface Bindungskoerper {
  sip_headers?: unknown;
  dynamic_variables?: Partial<Record<string, unknown>> | null | undefined;
}

export interface InitiationsSpeicher {
  tenantContext(tenantId: string): Promise<Kundenstand> | Kundenstand;
}

export type Kundenstand = Pick<Kundenkontext, "ownerName" | "firstName" | "timezone">;

type Anruf = Pick<GespeicherterAnruf, "id" | "tenantId" | "status" | "language"> & Partial<Pick<GespeicherterAnruf, "callerIsOwner">>;

interface Werkzeugkonfiguration {
  voice: { elevenLabsToolToken?: unknown; elevenLabsOutbound: { environment?: string } };
}

interface Eroeffnungsauftrag {
  kunde: Kundenstand;
  call: Anruf;
}

type Recherchetor = (call: Anruf) => boolean;
const OHNE_RECHERCHETOR: Recherchetor = () => false;

type Textpaket = ReturnType<typeof inboundElLocaleOf>["gespraechTexte"];

interface Sollform extends Pick<Kundenkontext, "ownerName" | "firstName"> {
  bundle: Textpaket;
  variante: string;
}

interface Eroeffnung {
  text: string;
  override: AnrufStart["override"];
  fremd: string;
  sollform: Sollform;
}

interface Antwort {
  type: string;
  dynamic_variables: Record<string, unknown>;
  conversation_config_override: AnrufStart["override"];
}

export const EL_CALL_BINDING_VARIABLE = "sip_hermes_call_binding";
export const INITIATION_RESPONSE_TYPE = "conversation_initiation_client_data";

export const SIP_HEADERS_FORM = Object.freeze({
  OBJEKT: "objekt",
  LISTE: "liste",
  FEHLT: "fehlt",
  UNBEKANNT: "unbekannt",
});

const HEADER_KLEIN = EL_CALL_BINDING_SIP_HEADER.toLowerCase();
const KEIN_TOKEN = "";
const FIRST_MESSAGE_PFAD = OVERRIDE_FIRST_MESSAGE_LEAF_PATHS[0];
const OHNE_AUFTRAG = Object.freeze({ costProfile: null });
const OHNE_GEGENSTELLE = "";

const TOKEN_TEXT = z.string().catch(KEIN_TOKEN);
const KOPFZEILE = z.object({ name: z.string(), value: z.unknown() }).catch({ name: KEIN_TOKEN });
const KOPFZEILEN_LISTE = z.array(KOPFZEILE);
const KOPFZEILEN_OBJEKT = z.record(z.string(), z.unknown());
const TEXT = z.string();
const PFADBAUM = z.custom<Parameters<typeof overrideValueAtPath>[0]>(isPlainObject).catch(undefined);

const alsToken = (wert: unknown): string => TOKEN_TEXT.parse(wert);
const blattAn = (override: unknown, pfad: string): unknown => overrideValueAtPath(PFADBAUM.parse(override), pfad);

export function sipHeadersFormOf(body: Bindungskoerper | null | undefined): string {
  const kopfzeilen = body?.sip_headers;
  if (kopfzeilen === undefined || kopfzeilen === null) return SIP_HEADERS_FORM.FEHLT;
  if (Array.isArray(kopfzeilen)) return SIP_HEADERS_FORM.LISTE;
  return isPlainObject(kopfzeilen) ? SIP_HEADERS_FORM.OBJEKT : SIP_HEADERS_FORM.UNBEKANNT;
}

function tokenAusObjekt(kopfzeilen: Record<string, unknown>) {
  const schluessel = Object.keys(kopfzeilen).find((name) => name.toLowerCase() === HEADER_KLEIN);
  return schluessel ? alsToken(kopfzeilen[schluessel]) : KEIN_TOKEN;
}

function tokenAusListe(kopfzeilen: z.infer<typeof KOPFZEILEN_LISTE>) {
  const eintrag = kopfzeilen.find((kandidat) => kandidat.name.toLowerCase() === HEADER_KLEIN);
  return alsToken(eintrag?.value);
}

function tokenAusKopfzeilen(body: Bindungskoerper | null | undefined) {
  const form = sipHeadersFormOf(body);
  const kopfzeilen = body?.sip_headers;
  if (form === SIP_HEADERS_FORM.OBJEKT) return tokenAusObjekt(KOPFZEILEN_OBJEKT.parse(kopfzeilen));
  if (form === SIP_HEADERS_FORM.LISTE) return tokenAusListe(KOPFZEILEN_LISTE.parse(kopfzeilen));
  return KEIN_TOKEN;
}

export function callBindingTokenOf(body: Bindungskoerper | null | undefined): string {
  return tokenAusKopfzeilen(body) || alsToken(body?.dynamic_variables?.[EL_CALL_BINDING_VARIABLE]);
}

function inboundDynamicVariables({
  owner,
  time,
  variante,
  fremdEroeffnung,
  lookupAllowed,
  tenantToken,
  environment,
}: {
  owner: string;
  time: ReturnType<typeof callTimeContext>;
  variante: string;
  fremdEroeffnung: string;
  lookupAllowed: boolean;
  tenantToken: string;
  environment: string | undefined;
}) {
  return {
    ...dynamicVariables({
      call: OHNE_AUFTRAG,
      owner,
      begruessung: begruessungAus(null),
      openingLine: "",
      time,
      consultAllowed: false,
      lookupAllowed,
      tenantToken,
      environment,
    }),
    voicemail_line: "",
    inbound_situation: inboundSituationFuer({ variante, owner, fremdEroeffnung }),
    ...gespraechslage({
      eingehend: true,
      owner,
      callee: OHNE_GEGENSTELLE,
      ownerAmTelefon: variante === EROEFFNUNG_VARIANTE.OWNER,
      pflichtsatz: fremdEroeffnung,
      objective: "",
      mandate: null,
      time,
      consultAllowed: false,
      lookupAllowed,
    }),
  };
}

function inboundSituationFuer({ variante, owner, fremdEroeffnung }: { variante: string; owner: string; fremdEroeffnung: string }) {
  const vorlage = LOCALES.en.prompt;
  return variante === EROEFFNUNG_VARIANTE.OWNER
    ? vorlage.inboundSituationOwner({ owner, fremdEroeffnung })
    : vorlage.inboundSituation({ owner });
}

function inboundEroeffnungFuer({ kunde, call }: Eroeffnungsauftrag): Eroeffnung {
  const locale = inboundElLocaleOf({ call });
  const bundle = locale.gespraechTexte;
  const { ownerName, firstName } = kunde;
  const fremd = bundle.inboundEroeffnung(ownerName);
  const ownerText = call.callerIsOwner === true ? bundle.inboundEroeffnungOwner(firstName) : "";
  const variante = ownerText ? EROEFFNUNG_VARIANTE.OWNER : EROEFFNUNG_VARIANTE.FREMD;
  const start = anrufStart({ sprachen: locale, dritt: fremd, ownerEroeffnung: ownerText, eroeffnungGesagt: false, eingehend: true });
  return {
    text: start.eroeffnung,
    override: start.override,
    fremd,
    sollform: { bundle, ownerName, firstName, variante },
  };
}

function defekteDerEroeffnung(text: unknown, sollform: Sollform) {
  const klammer = klammerOhneTags(String(text), agentTtsModell()) ? [KLAMMER_IM_SPRECHTEXT] : [];
  return [...inboundEroeffnungDefekte({ text, ...sollform }), ...klammer];
}

export function inboundEroeffnungsDefekteFuer({ kunde, call }: Eroeffnungsauftrag): string[] {
  const { text, sollform } = inboundEroeffnungFuer({ kunde, call });
  return defekteDerEroeffnung(text, sollform);
}

const istSichererText = (wert: unknown) => TEXT.safeParse(wert).success && !String(wert).includes(PLACEHOLDER_OPENER);

function unsichereVariablen(variablen: Record<string, unknown>) {
  return Object.entries(variablen)
    .filter(([, wert]) => !istSichererText(wert))
    .map(([name]) => `dynamic_variables.${name}`);
}

function unsichereOverridePfade(override: AnrufStart["override"]) {
  const pfade = overrideLeafPaths(override, []);
  const verboten = verboteneOverridePfade(override, OVERRIDE_ALL_LEAF_PATHS);
  const unsicher = pfade.filter((pfad) => !istSichererText(blattAn(override, pfad)));
  const eroeffnung = blattAn(override, FIRST_MESSAGE_PFAD);
  const ohneEroeffnung = typeof eroeffnung === "string" && eroeffnung.trim() ? [] : [FIRST_MESSAGE_PFAD];
  return [...verboten, ...unsicher, ...ohneEroeffnung];
}

const EROEFFNUNG_BEFUND_PRAEFIX = "eroeffnung.";

function eroeffnungsDefekteDer(antwort: Antwort, sollform: Sollform) {
  const text = blattAn(antwort.conversation_config_override, FIRST_MESSAGE_PFAD);
  return defekteDerEroeffnung(text, sollform).map((defekt) => `${EROEFFNUNG_BEFUND_PRAEFIX}${defekt}`);
}

function assertAntwortSicher(antwort: Antwort, { callId, sollform }: { callId: string; sollform: Sollform }) {
  const befunde = [
    ...unsichereVariablen(antwort.dynamic_variables),
    ...unsichereOverridePfade(antwort.conversation_config_override),
    ...eroeffnungsDefekteDer(antwort, sollform),
  ];
  if (befunde.length === 0) return;
  throw new Error(`Init-Antwort abgebrochen (call=${callId}): unsichere Felder ${[...new Set(befunde)].join(", ")}`);
}

export function buildInitiationResponse({
  kunde,
  config,
  call,
  jetzt,
  lookupAvailableFor = OHNE_RECHERCHETOR,
}: Eroeffnungsauftrag & { config: Werkzeugkonfiguration; jetzt: () => Date; lookupAvailableFor?: Recherchetor }): Antwort {
  const eroeffnung = inboundEroeffnungFuer({ kunde, call });
  const { sollform, fremd } = eroeffnung;
  const { bundle, ownerName, variante } = sollform;
  const owner = auftraggeberAusdruck(ownerName, bundle.disclosureOwnerFallback);
  const time = callTimeContext({
    tenantTimezone: kunde.timezone ?? null,
    callee: OHNE_GEGENSTELLE,
    jetzt,
  });
  const antwort = {
    type: INITIATION_RESPONSE_TYPE,
    dynamic_variables: inboundDynamicVariables({
      owner,
      time,
      variante,
      fremdEroeffnung: fremd,
      lookupAllowed: lookupAvailableFor(call),
      tenantToken: tenantToolToken({ secret: config.voice.elevenLabsToolToken, tenantId: call.tenantId }),
      environment: config.voice.elevenLabsOutbound.environment,
    }),
    conversation_config_override: eroeffnung.override,
  };
  assertAntwortSicher(antwort, { callId: call.id, sollform });
  return antwort;
}
