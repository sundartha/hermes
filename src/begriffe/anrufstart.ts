import { z } from "zod";

export interface Sprachwahl {
  disclosure: (ownerName: string | null) => string;
  voicemailBody: (openingLine: string) => string;
}

export function providerVoicemailMessage({ locale, ownerName, openingLine }: { locale: Sprachwahl; ownerName: string; openingLine: string }): string {
  return [locale.disclosure(ownerName), locale.voicemailBody(openingLine)].join(" ");
}

export function offenlegungssatz(locale: Sprachwahl, ownerName: string | null): string {
  return locale.disclosure(ownerName);
}

export function eroeffnungsVariablen({ openingLine, eroeffnung }: { openingLine: string; eroeffnung: string }): { opening_line: string; eroeffnung: string } {
  return { opening_line: openingLine, eroeffnung };
}

export const EROEFFNUNG_ZEILE = z.object({
  opening_line: z.string().nullable(),
  opening_line_sha256: z.string().nullable(),
});

interface Sprachen {
  language: string;
  providerLanguage: string;
  voiceId: string;
}

export interface AnrufStartEingabe {
  sprachen: Sprachen;
  dritt: string;
  ownerEroeffnung: string;
  eroeffnungGesagt: boolean;
  eingehend?: boolean | undefined;
  elevenLabsWaehlt?: boolean | undefined;
}

interface Override {
  agent: { language: string; first_message?: string };
  tts?: { voice_id: string };
}

interface Gemeinsam {
  sprache: string;
  eroeffnung: string;
  firstMessage: string | null;
  override: Override;
}

export type AnrufStart =
  | (Gemeinsam & { sprecher: "vorspann" })
  | (Gemeinsam & { sprecher: "agent" });

function overrideVon({ language, voiceId }: { language: string; voiceId: string }, firstMessage: string | null): Override {
  return {
    agent: { language, ...(firstMessage === null ? {} : { first_message: firstMessage }) },
    ...(voiceId ? { tts: { voice_id: voiceId } } : {}),
  };
}

export function anrufStart({ sprachen, dritt, ownerEroeffnung, eroeffnungGesagt, eingehend, elevenLabsWaehlt }: AnrufStartEingabe): AnrufStart {
  const gemeinsam = { sprache: sprachen.language };
  const providerSprache = { language: sprachen.providerLanguage, voiceId: sprachen.voiceId };
  if (eroeffnungGesagt) {
    return { ...gemeinsam, sprecher: "vorspann", eroeffnung: "", firstMessage: "", override: overrideVon(providerSprache, "") };
  }
  const erste = ownerEroeffnung || (eingehend || elevenLabsWaehlt ? dritt : "") || null;
  return { ...gemeinsam, sprecher: "agent", eroeffnung: ownerEroeffnung || dritt, firstMessage: erste, override: overrideVon(providerSprache, erste) };
}
