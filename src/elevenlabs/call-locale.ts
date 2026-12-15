import { SUPPORTED_LANGUAGES } from "../i18n/locales.ts";
import { kundentext, type Textpaket } from "../i18n/kundentext.ts";
import { RUECKFALL_SPRACHE, spracheVon } from "../i18n/sprache.ts";
import { EINGANGSSPRACHE } from "../konfiguration/standardsprache.ts";
import { EINE_STIMME_ID } from "./stimme-festlegen.ts";
import { ersteAeusserung } from "../anrufe/start/anrufstart.ts";

interface AnrufSprache {
  language: Textpaket["language"];
  providerLanguage: string;
  disclosureLanguage: string;
  voiceId: string;
  firstMessage: string;
  disclosureOwnerFallback: string;
  gespraechTexte: Textpaket;
  offenlegungTexte: Textpaket;
}

const sprachwahlFuer = (language: string) => kundentext(language, (paket) => paket);

const OFFENLEGUNG_OHNE_LANDESTEXT = "en";

function conversationLanguageOf(callLanguage: string | undefined): string {
  return callLanguage ? spracheVon(callLanguage) : RUECKFALL_SPRACHE;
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
  const providerLanguage = callLanguage && anbieterSpracheDurchreichen ? spracheVon(callLanguage) : gespraech.language;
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
    callLanguage: call.language ?? RUECKFALL_SPRACHE,
    anbieterSpracheDurchreichen: true,
  });
}

export function inboundElLocaleOf({ call }: { call: Pick<LocaleAnruf, "language"> }): AnrufSprache {
  const gespeichert = call.language ?? "";
  return callLocaleFor({
    ownerName: null,
    callLanguage: gespeichert === "" ? EINGANGSSPRACHE : gespeichert,
    anbieterSpracheDurchreichen: false,
  });
}
