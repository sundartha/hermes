import {
  MS_PER_SECOND,
  anfrage as anfrageNachAussen,
  jetztDatum,
  jetztMs,
} from "../utils/eingang.ts";
import {
  type AnrufStart,
  type GespeicherterAnruf,
  type Kundenkontext,
  anrufStart,
  elevenLabsWaehlt,
  eroeffnungsVariablen,
  offenlegungssatz,
  callLimitMs,
  ELEVENLABS_HOECHSTDAUER_S,
  START_UNKLAR_REASON,
  resolveProfileFrom,
} from "../begriffe/eingang.ts";
import { callLocaleOf } from "./call-locale.ts";
import {
  type Begruessung,
  begruessungAus,
  besitzerEroeffnung,
  sprachwahlAus,
  afterGreeting,
} from "../i18n/eingang.ts";
import { tenantToolToken } from "./tenant-tool-token.ts";
import { assertEroeffnungGeprueft } from "./eroeffnungs-waechter.ts";
import { fetchConversation, listConversations } from "./convai.ts";
import { type AnrufBeauftragung, makeAnrufBeauftragung } from "./anruf-beauftragen.ts";
import { makeAnrufstartAuftrag } from "./anrufstart-auftrag.ts";
import { macheAnrufstartFesthalten } from "./anrufstart-festhalten.ts";
import { auftraggeberAusdruck, backgroundText, calleeRelationText, constraintsText, mandateText, voicemailText } from "./auftragstexte.ts";
import { type Eroeffnungsquellen, begruessungFuer, drittEroeffnung, gepruefteZeile, ownerFirstMessage } from "./eroeffnung.ts";
import { spokenTimezoneName } from "./nanp-area-codes.ts";
import { callTimeContext } from "./time-context.ts";
import { begruessungHinweis } from "./begruessung-hinweis.ts";
import { alsText, gespraechslage, werkzeugTor } from "./gespraechslage.ts";
import { type GespraechAbruf, macheGespraechAbfrage, macheGespraechAbruf } from "./gespraech-abrufen.ts";
import { type GespraechBeenden, macheGespraechBeenden } from "./gespraech-beenden.ts";
import { macheGespraechSichern } from "./gespraech-sichern.ts";
import { agentTtsModell } from "./agent-stimme.ts";
import { KlammerImSprechtext, sprechtext } from "./sprechtext.ts";
import { meldeBegruessung, meldeVorspannEroeffnung } from "./vorspann-erzeugen.ts";
import { ermittleStimmenAnzahl } from "./wirksame-stimme.ts";

type Auftrag = Partial<
  Pick<GespeicherterAnruf, "to" | "goal" | "constraints" | "context" | "briefing" | "mandate" | "consults" | "elBoundAt" | "calleeIsOwner">
>;

type Anruf = Pick<
  GespeicherterAnruf,
  | "id"
  | "tenantId"
  | "to"
  | "goal"
  | "constraints"
  | "context"
  | "briefing"
  | "mandate"
  | "consults"
  | "elBoundAt"
  | "costProfile"
  | "maxDurationS"
  | "openingLine"
  | "openingLineSha256"
> &
  Partial<Pick<GespeicherterAnruf, "language" | "calleeIsOwner">>;

type Anrufstart = Anruf & Pick<GespeicherterAnruf, "from" | "startedAt" | "elevenlabsConversationId" | "callControlId">;

type Profil = ReturnType<typeof resolveProfileFrom>;
type Zeit = Partial<ReturnType<typeof callTimeContext>>;
type Kunde = Pick<Kundenkontext, "ownerName" | "firstName" | "timezone"> & { profile?: Partial<Profil> | null };

interface Werkzeugtore {
  consultAllowed?: boolean | undefined;
  lookupAllowed?: boolean | undefined;
}

interface Variablenquelle extends Werkzeugtore {
  call: Auftrag;
  agentBegruesst: boolean;
  owner: string;
  begruessung: Begruessung;
  openingLine: string;
  eroeffnung?: string;
  time: Zeit;
  tenantToken: string;
  eroeffnungGesagt?: string | undefined;
  callLimitS?: string;
  environment?: string | undefined;
}

type Variablen = Record<
  | "eroeffnung_gesagt"
  | "begruessung_hinweis"
  | "consult_available"
  | "lookup_available"
  | "opening_line"
  | "eroeffnung"
  | "owner_name"
  | "callee"
  | "objective"
  | "constraints"
  | "background"
  | "mandate"
  | "owner_timezone"
  | "callee_timezone"
  | "today"
  | "callee_relation"
  | "voicemail_line"
  | "call_limit_s"
  | "inbound_situation"
  | "tenant_token",
  string
>;

interface Inhaltsanfrage extends Werkzeugtore {
  call: Auftrag & Pick<GespeicherterAnruf, "costProfile" | "maxDurationS">;
  openingLine: string;
  ownerName: string;
  firstName: string;
  time: Zeit;
  locale: ReturnType<typeof callLocaleOf>;
  begruessung: Begruessung;
  tenantToken: string;
  eroeffnungGesagt?: string;
  environment?: string | undefined;
}

interface Startinhalt {
  dynamic_variables: Variablen & ReturnType<typeof gespraechslage>;
  conversation_config_override: AnrufStart["override"] & { conversation?: { max_duration_seconds: number } };
  environment?: string | undefined;
}

type Beendeteile = Parameters<typeof macheGespraechBeenden>[0];
type Abfrageteile = Parameters<typeof macheGespraechAbfrage>[0];
type Beauftragungsteile = Parameters<typeof makeAnrufBeauftragung<Anrufstart>>[0];
type Auftragsteile = Parameters<typeof makeAnrufstartAuftrag<Anrufstart>>[0];
type Festhalteteile = Parameters<typeof macheAnrufstartFesthalten>[0];

type Verbindung = Pick<Auftragsteile, "starte" | "sperren" | "platz" | "beendeOhneWahl" | "armeTimer" | "jetztMs">;
type Anbieterkonto = ReturnType<Beauftragungsteile["konto"]> &
  ReturnType<Parameters<typeof macheGespraechAbruf>[0]> & {
    environment?: string;
    resultPollMs?: number;
    anrufstartWartefristMs?: number;
  };

interface Konfiguration {
  voice: { elevenLabsToolToken?: unknown; elevenLabsOutbound: Anbieterkonto };
  safety: { fakeOriginate: boolean };
}

interface Inhaltsteile {
  store: { tenantContext: (tenantId: string) => Promise<Kunde> };
  texte: Eroeffnungsquellen["texte"];
  config: Konfiguration;
  consultAllowedForCall: (call: Anruf, profil: Profil) => boolean;
  lookupAvailableFor: (call: Anruf) => boolean | Promise<boolean>;
}

type InitInhaltFor = (call: Anruf, eroeffnungGesagt?: string, kunde?: Kunde) => Promise<Startinhalt>;

interface Abhaengigkeiten
  extends Omit<Beendeteile, "store" | "konto" | "persistProviderResult" | "stimmenAnzahlFuer" | "fetchConversationSoft">,
    Pick<Abfrageteile, "ergebnisSchreiben">,
    Pick<Beauftragungsteile, "hatAusgang">,
    Pick<Inhaltsteile, "texte" | "config">,
    Partial<Pick<Inhaltsteile, "consultAllowedForCall" | "lookupAvailableFor">>,
    Partial<Pick<Abfrageteile, "umhuelleAbschluss">>,
    Partial<Pick<Festhalteteile, "wendeStartfehlerAn">> {
  store: Inhaltsteile["store"] &
    Beendeteile["store"] &
    Abfrageteile["store"] &
    Beauftragungsteile["store"] &
    Auftragsteile["store"] &
    Festhalteteile["store"] &
    Parameters<typeof macheGespraechSichern>[0] &
    Parameters<typeof ermittleStimmenAnzahl>[0]["store"];
}

interface ElevenLabsOutbound
  extends Pick<GespraechBeenden, "endActiveCall">,
    Pick<GespraechAbruf, "holeGespraech">,
    Pick<ReturnType<typeof macheGespraechAbfrage>, "uebernimmGespraech" | "abfrageDurchLauf"> {
  macheAnrufstartAuftrag: (verbindung: Verbindung) => ReturnType<typeof makeAnrufstartAuftrag<Anrufstart>>;
  anrufBeauftragung: AnrufBeauftragung<Anrufstart>;
  initInhaltFor: InitInhaltFor;
}

const calleeZoneFactSentence = (zone: string): string =>
  `\nThe person you are calling is in the ${zone} time zone - convert every time you agree between those two zones and say which zone you mean.`;

const calleeZoneHypothesisSentence = (zone: string): string =>
  `\nThe person you are calling is probably in the ${zone} time zone. That is an assumption derived from their area code, it is not confirmed, and it may be wrong. Before you name any specific time, confirm it in one short sentence, for example: "I have you down as ${spokenTimezoneName(zone)} - is that right?" Once they have confirmed it, convert every time you agree between those two zones and say which zone you mean.`;

const CALLEE_ZONE_UNKNOWN_SENTENCE = `\nYou do not know which time zone the person you are calling is in, and you must not guess one. Never name an absolute time while the zone is unknown - no specific time, no clock time. Stay vague instead ("tomorrow morning") and let them name the exact time; then repeat it back together with the time zone they used.`;

function calleeTimezoneText({ calleeZone, calleeZoneHypothesis }: Zeit): string {
  if (calleeZone) return calleeZoneFactSentence(calleeZone);
  if (calleeZoneHypothesis) return calleeZoneHypothesisSentence(calleeZoneHypothesis);
  return CALLEE_ZONE_UNKNOWN_SENTENCE;
}

const ohneRueckfrageTor = () => false;

const ohneRechercheTor = () => false;

export function dynamicVariables({
  call,
  agentBegruesst,
  owner,
  begruessung,
  openingLine,
  eroeffnung = "",
  time,
  consultAllowed,
  lookupAllowed,
  tenantToken,
  eroeffnungGesagt = "",
  callLimitS = "",
  environment,
}: Variablenquelle): Variablen {
  const gesagt = eroeffnungGesagt || eroeffnung;
  return {
    eroeffnung_gesagt: gesagt,
    begruessung_hinweis: begruessungHinweis({ umgebung: environment, agentBegruesst, gesagt }),
    consult_available: werkzeugTor(consultAllowed),
    lookup_available: werkzeugTor(lookupAllowed),
    ...eroeffnungsVariablen({ openingLine: afterGreeting(openingLine), eroeffnung }),
    owner_name: owner,
    callee: alsText(call.to),
    objective: alsText(call.goal),
    constraints: constraintsText(call.constraints),
    background: backgroundText({ call, consultAllowed, nowMs: jetztMs() }),
    mandate: mandateText(call.mandate),
    owner_timezone: alsText(time.ownerZone),
    callee_timezone: calleeTimezoneText(time),
    today: alsText(time.today),
    callee_relation: calleeRelationText({ call, owner, begruessung }),
    voicemail_line: voicemailText({ owner, begruessung, openingLine }),
    call_limit_s: callLimitS,
    inbound_situation: "",
    tenant_token: tenantToken,
  };
}

function nurSprechtext(inhalt: Startinhalt): Startinhalt {
  const { agent } = inhalt.conversation_config_override;
  const variablen = inhalt.dynamic_variables;
  const gesprochen = [agent.first_message, variablen.eroeffnung, variablen.opening_line, variablen.voicemail_line];
  for (const text of gesprochen.filter(Boolean)) sprechtext(String(text), agentTtsModell());
  return inhalt;
}

function ausgehendeLage({ call, owner, begruessung, time, consultAllowed, lookupAllowed }: Pick<Variablenquelle, "call" | "owner" | "begruessung" | "time"> & Werkzeugtore): ReturnType<typeof gespraechslage> {
  return gespraechslage({
    eingehend: false,
    owner,
    callee: alsText(call.to),
    ownerAmTelefon: call.calleeIsOwner === true,
    pflichtsatz: offenlegungssatz(sprachwahlAus(begruessung), owner),
    objective: alsText(call.goal),
    mandate: call.mandate,
    time,
    consultAllowed,
    lookupAllowed,
  });
}

function initiationContent({
  call,
  openingLine,
  ownerName,
  firstName,
  time,
  locale,
  begruessung,
  consultAllowed,
  lookupAllowed,
  tenantToken,
  eroeffnungGesagt,
  environment,
}: Inhaltsanfrage): Startinhalt {
  const owner = auftraggeberAusdruck(ownerName, begruessung.ersatz);
  const hoechstdauerS = callLimitMs(call, ELEVENLABS_HOECHSTDAUER_S) / MS_PER_SECOND;
  const start = anrufStart({
    sprachen: locale,
    dritt: drittEroeffnung({ begruessung, owner, firstName, openingLine }).text,
    ownerEroeffnung: ownerFirstMessage({ call, begruessung, firstName, openingLine }),
    eroeffnungGesagt: Boolean(eroeffnungGesagt),
    elevenLabsWaehlt: elevenLabsWaehlt(call),
  });
  return nurSprechtext({
    dynamic_variables: {
      ...dynamicVariables({
        call,
        agentBegruesst: elevenLabsWaehlt(call),
        owner,
        begruessung,
        openingLine,
        eroeffnung: start.eroeffnung,
        time,
        consultAllowed,
        lookupAllowed,
        tenantToken,
        eroeffnungGesagt,
        callLimitS: String(hoechstdauerS),
        environment,
      }),
      ...ausgehendeLage({ call, owner, begruessung, time, consultAllowed, lookupAllowed }),
    },
    conversation_config_override: {
      ...start.override,
      ...(elevenLabsWaehlt(call) ? { conversation: { max_duration_seconds: hoechstdauerS } } : {}),
    },
    ...(environment === "production" ? {} : { environment }),
  });
}

const PRUEFZEILE = ".";

const OHNE_ANRUF = Object.freeze({ costProfile: null, maxDurationS: null });

export function anrufSprechtextHatKlammer({
  ownerName,
  firstName,
  language,
}: {
  ownerName: string | null;
  firstName: string | null;
  language: string | undefined;
}): boolean {
  try {
    initiationContent({
      call: OHNE_ANRUF,
      openingLine: PRUEFZEILE,
      ownerName: alsText(ownerName),
      firstName: alsText(firstName),
      time: {},
      locale: callLocaleOf({ call: { language } }),
      begruessung: begruessungAus(null),
      tenantToken: "",
    });
    return false;
  } catch (fehler) {
    return fehler instanceof KlammerImSprechtext;
  }
}

function makeInhaltsAnfrage({ store, texte, config, consultAllowedForCall, lookupAvailableFor }: Inhaltsteile) {
  return async function inhaltsAnfrageFor(call: Anruf, kunde?: Kunde) {
    const { ownerName, firstName, timezone, profile } = kunde ?? (await store.tenantContext(call.tenantId));
    const frischesProfil = resolveProfileFrom(call.tenantId, profile);
    const time = callTimeContext({
      tenantTimezone: timezone ?? null,
      callee: call.to,
      jetzt: () => jetztDatum(),
    });
    const locale = callLocaleOf({ call });
    const begruessung = await begruessungFuer(texte, call);
    const consultAllowed = consultAllowedForCall(call, frischesProfil);
    const lookupAllowed = await lookupAvailableFor(call);
    const tenantToken = tenantToolToken({
      secret: config.voice.elevenLabsToolToken,
      tenantId: call.tenantId,
    });
    const { environment } = config.voice.elevenLabsOutbound;
    return { call, openingLine: gepruefteZeile(call), ownerName, firstName, time, locale, begruessung, consultAllowed, lookupAllowed, tenantToken, environment };
  };
}

const uebergebeneEroeffnung = ({ conversation_config_override: override, dynamic_variables: variablen }: Startinhalt): string =>
  [override.agent.first_message, variablen.eroeffnung, variablen.eroeffnung_gesagt].find(Boolean) ?? "";

function begruessungsRahmen(call: Pick<Anruf, "calleeIsOwner">, ownerEroeffnung: string): string {
  return call.calleeIsOwner === true && ownerEroeffnung ? "eigen" : "dritt";
}

function kiSatzDesAnrufs({ call, begruessung, ownerName, firstName, openingLine }: Inhaltsanfrage): string {
  if (ownerFirstMessage({ call, begruessung, firstName, openingLine })) return besitzerEroeffnung(begruessung, firstName);
  const owner = auftraggeberAusdruck(ownerName, begruessung.ersatz);
  return drittEroeffnung({ begruessung, owner, firstName, openingLine }).kiSatz;
}

function makeInitInhalt(inhaltsAnfrageFor: ReturnType<typeof makeInhaltsAnfrage>): InitInhaltFor {
  return async function initInhaltFor(call, eroeffnungGesagt, kunde) {
    const anfrage = await inhaltsAnfrageFor(call, kunde);
    const inhalt = initiationContent(anfrage);
    const pruefkoerper = {
      conversation_initiation_client_data: {
        dynamic_variables: inhalt.dynamic_variables,
        conversation_config_override: inhalt.conversation_config_override,
      },
    };
    assertEroeffnungGeprueft(pruefkoerper, call.id, {
      calleeIsOwner: call.calleeIsOwner === true,
      kiHinweis: kiSatzDesAnrufs(anfrage),
      elevenLabsWaehlt: elevenLabsWaehlt(call),
    });
    const gesendet = eroeffnungGesagt ? initiationContent({ ...anfrage, eroeffnungGesagt }) : inhalt;
    meldeVorspannEroeffnung({ callId: call.id, text: uebergebeneEroeffnung(gesendet) });
    meldeBegruessung({
      callId: call.id,
      weg: eroeffnungGesagt ? "vorspann" : "agent",
      rahmen: begruessungsRahmen(call, ownerFirstMessage(anfrage)),
      sprache: anfrage.locale.providerLanguage,
      satz: anfrage.openingLine,
    });
    return gesendet;
  };
}

function macheAnrufstartAuftragMit(
  verbindung: Verbindung,
  {
    store,
    config,
    settings,
    haltAnrufStartFest,
    finishWithoutProviderResult,
  }: Pick<Auftragsteile, "store" | "haltAnrufStartFest"> &
    Pick<GespraechBeenden, "finishWithoutProviderResult"> & { config: Konfiguration; settings: () => Anbieterkonto },
) {
  return makeAnrufstartAuftrag<Anrufstart>({
    ...verbindung,
    store,
    anbieterGespraeche: {
      liste: (query) => listConversations({ fetchImpl: anfrageNachAussen, account: settings(), query }),
      hole: (conversationId) => fetchConversation({ fetchImpl: anfrageNachAussen, account: settings(), conversationId }),
    },
    haltAnrufStartFest,
    beendeStartUnklar: (callId) =>
      finishWithoutProviderResult({ callId, nowMs: jetztMs(), failureReason: START_UNKLAR_REASON }),
    mandantenToken: (tenantId) => tenantToolToken({ secret: config.voice.elevenLabsToolToken, tenantId }),
    wartefristMs: settings().anrufstartWartefristMs,
  });
}

export function makeElevenLabsOutbound({
  store,
  texte,
  config,
  beendeAnruf,
  ergebnisSchreiben,
  terminateAndBillCall,
  billThunk,
  finishCall,
  consultAllowedForCall = ohneRueckfrageTor,
  lookupAvailableFor = ohneRechercheTor,
  endCarrierCall,
  umhuelleAbschluss = (abschluss) => abschluss,
  wendeStartfehlerAn = () => Promise.resolve(),
  hatAusgang,
}: Abhaengigkeiten): ElevenLabsOutbound {
  for (const [name, funktion] of Object.entries<unknown>({ beendeAnruf, ergebnisSchreiben }))
    if (typeof funktion !== "function") throw new TypeError(`makeElevenLabsOutbound: ${name} fehlt`);
  const settings = () => config.voice.elevenLabsOutbound;
  const initInhaltFor = makeInitInhalt(makeInhaltsAnfrage({ store, texte, config, consultAllowedForCall, lookupAvailableFor }));

  const stimmenAnzahlFuer = (callId: string) => ermittleStimmenAnzahl({ store, config, callId });
  const sichern = macheGespraechSichern(store);
  const abruf = macheGespraechAbruf(settings);
  const beenden = macheGespraechBeenden({
    store,
    konto: settings,
    beendeAnruf,
    finishCall,
    terminateAndBillCall,
    billThunk,
    endCarrierCall,
    persistProviderResult: sichern.persistProviderResult,
    stimmenAnzahlFuer,
    fetchConversationSoft: abruf.fetchConversationSoft,
  });
  const { planeNaechsteAbfrage, uebernimmGespraech, abfrageDurchLauf } = macheGespraechAbfrage({
    store,
    abfrageAbstandMs: () => settings().resultPollMs ?? 0,
    abruf,
    beenden,
    sichern,
    stimmenAnzahlFuer,
    ergebnisSchreiben,
    umhuelleAbschluss,
  });
  const haltAnrufStartFest = macheAnrufstartFesthalten({ store, planeNaechsteAbfrage, wendeStartfehlerAn });

  return {
    macheAnrufstartAuftrag: (verbindung) =>
      macheAnrufstartAuftragMit(verbindung, {
        store, config, settings, haltAnrufStartFest,
        finishWithoutProviderResult: beenden.finishWithoutProviderResult,
      }),
    anrufBeauftragung: makeAnrufBeauftragung<Anrufstart>({
      store,
      konto: settings,
      nurErfunden: () => config.safety.fakeOriginate,
      hatAusgang,
      initInhaltFor,
      haltAnrufStartFest,
    }),
    initInhaltFor,
    endActiveCall: beenden.endActiveCall,
    holeGespraech: abruf.holeGespraech,
    uebernimmGespraech,
    abfrageDurchLauf,
  };
}
