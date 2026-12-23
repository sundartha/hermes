import { kundentext, type Textpaket } from "../i18n/kundentext.ts";
import { RUECKFALL_SPRACHE, spracheVon } from "../i18n/sprache.ts";
import { EINE_STIMME_ID } from "./stimme-festlegen.ts";

interface AnrufSprache {
  language: Textpaket["language"];
  providerLanguage: string;
  voiceId: string;
  gespraechTexte: Textpaket;
}

const sprachwahlFuer = (language: string) => kundentext(language, (paket) => paket);

function conversationLanguageOf(callLanguage: string | undefined): string {
  return callLanguage ? spracheVon(callLanguage) : RUECKFALL_SPRACHE;
}

export function callLocaleFor({
  callLanguage,
  anbieterSpracheDurchreichen,
}: {
  callLanguage?: string | undefined;
  anbieterSpracheDurchreichen?: boolean | undefined;
}): AnrufSprache {
  const gespraech = sprachwahlFuer(conversationLanguageOf(callLanguage));
  const providerLanguage = callLanguage && anbieterSpracheDurchreichen ? spracheVon(callLanguage) : gespraech.language;
  return {
    language: gespraech.language,
    providerLanguage,
    voiceId: EINE_STIMME_ID,
    gespraechTexte: gespraech,
  };
}

export interface LocaleAnruf {
  language?: string | null | undefined;
}

export function callLocaleOf({ call }: { call: LocaleAnruf }): AnrufSprache {
  return callLocaleFor({
    callLanguage: call.language ?? RUECKFALL_SPRACHE,
    anbieterSpracheDurchreichen: true,
  });
}

export function inboundElLocaleOf({ call }: { call: Pick<LocaleAnruf, "language"> }): AnrufSprache {
  const gespeichert = call.language ?? "";
  return callLocaleFor({
    callLanguage: gespeichert === "" ? RUECKFALL_SPRACHE : gespeichert,
    anbieterSpracheDurchreichen: false,
  });
}
