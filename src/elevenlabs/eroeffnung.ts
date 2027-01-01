import { type GespeicherterAnruf, type Kundenkontext, openingLineHash } from "../begriffe/eingang.ts";
import {
  BEGRUESSUNG_BESTAND,
  type Begruessung,
  PLACEHOLDER_OPENER,
  RUECKFALL_SPRACHE,
  begruessungAus,
  besitzerEroeffnung,
  drittEroeffnung as drittEroeffnungText,
} from "../i18n/eingang.ts";
import { auftraggeberAusdruck } from "./auftragstexte.ts";
import { besitzerAnlassEroeffnung } from "./besitzer-anlass.ts";
import { callLocaleOf } from "./call-locale.ts";
import { alsText } from "./gespraechslage.ts";
import type { Eroeffnung } from "./vorspann-erzeugen.ts";

export type Eroeffnungsanruf = Pick<GespeicherterAnruf, "id" | "tenantId" | "openingLine" | "openingLineSha256"> &
  Partial<Pick<GespeicherterAnruf, "language" | "calleeIsOwner">>;

export interface Eroeffnungsquellen {
  store: { tenantContext: (tenantId: string) => Promise<Pick<Kundenkontext, "ownerName" | "firstName">> };
  texte: { texteFuer: (bestand: typeof BEGRUESSUNG_BESTAND, sprache: string) => Promise<Readonly<Record<string, string>> | null> };
}

interface Ansprache {
  begruessung: Begruessung;
  firstName: string;
  openingLine: string;
}

function sichereEroeffnung(eroeffnung: string): string {
  const text = eroeffnung.trim();
  return text.includes(PLACEHOLDER_OPENER) ? "" : text;
}

export function ownerFirstMessage({ call, begruessung, firstName, openingLine }: Ansprache & { call: Pick<Eroeffnungsanruf, "calleeIsOwner"> }): string {
  if (call.calleeIsOwner !== true) return "";
  return sichereEroeffnung(besitzerAnlassEroeffnung({ ownerOpening: (vorname) => besitzerEroeffnung(begruessung, vorname), firstName, openingLine }));
}

function vornameOhnePlatzhalter(firstName: string): string {
  const vorname = alsText(firstName);
  return vorname.includes(PLACEHOLDER_OPENER) ? "" : vorname;
}

export function drittEroeffnung({ begruessung, owner, firstName, openingLine }: Ansprache & { owner: string }): ReturnType<typeof drittEroeffnungText> {
  const { text, pflichtsatz, kiSatz } = drittEroeffnungText(begruessung, {
    ownerName: owner,
    firstName: vornameOhnePlatzhalter(firstName),
    reason: openingLine,
  });
  return { text: sichereEroeffnung(text), pflichtsatz, kiSatz };
}

function gespeicherteZeile(call: Eroeffnungsanruf): string | null {
  const zeile = call.openingLine;
  return typeof zeile === "string" && call.openingLineSha256 === openingLineHash(zeile) ? zeile : null;
}

export function gepruefteZeile(call: Eroeffnungsanruf): string {
  const zeile = gespeicherteZeile(call);
  if (zeile === null) {
    throw new Error(`Begruessungszeile fehlt oder passt nicht zum Annahme-Hash, kein Anrufstart: call=${call.id}`);
  }
  return zeile;
}

export async function begruessungFuer(texte: Eroeffnungsquellen["texte"], call: Pick<Eroeffnungsanruf, "language">): Promise<Begruessung> {
  return begruessungAus(await texte.texteFuer(BEGRUESSUNG_BESTAND, call.language ?? RUECKFALL_SPRACHE));
}

export async function eroeffnungFuerAnruf({ store, texte, call }: Eroeffnungsquellen & { call: Eroeffnungsanruf }): Promise<Eroeffnung> {
  const { ownerName, firstName } = await store.tenantContext(call.tenantId);
  const { voiceId } = callLocaleOf({ call });
  const begruessung = await begruessungFuer(texte, call);
  const openingLine = gespeicherteZeile(call);
  if (openingLine === null) return { text: "", pflichtsatz: "", voiceId };
  const ownerEroeffnung = ownerFirstMessage({ call, begruessung, firstName, openingLine });
  if (ownerEroeffnung) return { text: ownerEroeffnung, pflichtsatz: besitzerEroeffnung(begruessung, firstName), voiceId };
  const owner = auftraggeberAusdruck(ownerName, begruessung.ersatz);
  const { text, pflichtsatz } = drittEroeffnung({ begruessung, owner, firstName, openingLine });
  return { text, pflichtsatz, voiceId };
}
