import { SUPPORTED_LANGUAGES } from "../i18n/locales.ts";
import { textePaketFuer } from "../i18n/texte-paket.ts";
import { STARTSPRACHE } from "../konfiguration/standardsprache.ts";
import { EINE_STIMME_ID } from "./stimme-festlegen.ts";
import { ersteAeusserung } from "../anrufe/start/anrufstart.ts";

interface AnrufSprache {
  language: ReturnType<typeof textePaketFuer>["language"];
  providerLanguage: string;
  disclosureLanguage: string;
  voiceId: string;
  firstMessage: string;
  disclosureOwnerFallback: string;
  gespraechTexte: ReturnType<typeof textePaketFuer>;
  offenlegungTexte: ReturnType<typeof textePaketFuer>;
}

const sprachwahlFuer = (language: string) => textePaketFuer({ language });

const OFFENLEGUNG_OHNE_LANDESTEXT = "en";

function primaererSprachcode(code: string): string {
  return code.split("-")[0] ?? code;
}

function conversationLanguageOf(callLanguage: string | undefined): string {
  return callLanguage ? primaererSprachcode(callLanguage) : STARTSPRACHE;
}

function disclosureLanguageOf(callLanguage: string | undefined): string {
  const sprache = conversationLanguageOf(callLanguage);
  return SUPPORTED_LANGUAGES.includes(sprache) ? sprache : OFFENLEGUNG_OHNE_LANDESTEXT;
}

export function callLocaleFor({
  ownerName,
  callLanguage,
  anbieterSpracheDurchreichen,
}: {
  ownerName: string | null;
  callLanguage?: string | undefined;
  anbieterSpracheDurchreichen?: boolean | undefined;
}): AnrufSprache {
  const gespraech = sprachwahlFuer(conversationLanguageOf(callLanguage));
  const offenlegung = sprachwahlFuer(disclosureLanguageOf(callLanguage));
  const providerLanguage = callLanguage && anbieterSpracheDurchreichen ? primaererSprachcode(callLanguage) : gespraech.language;
  return {
    language: gespraech.language,
    providerLanguage,
    disclosureLanguage: offenlegung.language,
    voiceId: EINE_STIMME_ID,
    firstMessage: ersteAeusserung({ providerLanguage, offenlegung, ownerName }),
    disclosureOwnerFallback: offenlegung.disclosureOwnerFallback,
    gespraechTexte: gespraech,
    offenlegungTexte: offenlegung,
  };
}

export interface LocaleAnruf {
  language?: string | null | undefined;
}

export function callLocaleOf({ call, ownerName }: { call: LocaleAnruf; ownerName: string | null }): AnrufSprache {
  return callLocaleFor({
    ownerName,
    callLanguage: call.language ?? STARTSPRACHE,
    anbieterSpracheDurchreichen: true,
  });
}

export function inboundElLocaleOf({ call }: { call: Pick<LocaleAnruf, "language"> }): AnrufSprache {
  return callLocaleFor({
    ownerName: null,
    callLanguage: call.language ?? undefined,
    anbieterSpracheDurchreichen: false,
  });
}
