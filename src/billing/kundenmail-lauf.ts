import { z } from "zod";
import { jetztDatum } from "../utils/eingang.ts";
import { fehlerKennung } from "./mail-hilfen.ts";
import type { Anhang } from "./kundenmail-gestaltung.ts";
import { VORLAGEN } from "./kundenmail-vorlagen.ts";

export interface KundenmailAuftrag {
  anlass: string;
  thema?: string;
  stand?: string;
  tenantId: string;
  aboKennung: string;
  sprache: "de" | "en";
  planSlug: string | null;
  vertragsschlussAt: Date;
  daten: Record<string, unknown>;
  freigeben: boolean;
  jetzt: Date;
}

export interface OffeneKundenmail extends Omit<KundenmailAuftrag, "freigeben" | "jetzt"> {
  id: string;
  empfaenger: string | null;
  betreff: string | null;
  text: string | null;
  html: string | null;
  anhang: Anhang | null;
}

type GescheiterteMail = Pick<OffeneKundenmail, "id" | "tenantId" | "anlass">;

export interface KundenmailAblage {
  vormerken: (auftrag: KundenmailAuftrag) => Promise<void>;
  istEntfallen: (mail: OffeneKundenmail) => Promise<boolean>;
  naechsteOffene: (jetzt: Date) => Promise<OffeneKundenmail | null>;
  festschreiben: (mail: OffeneKundenmail, inhalt: Inhalt) => Promise<void>;
  alsVersendetMerken: (mail: OffeneKundenmail, jetzt: Date, anbieterKennung: string | null) => Promise<void>;
  ablegen: (mail: OffeneKundenmail, grund: string, jetzt: Date) => Promise<{ zuAlarmieren: boolean }>;
  ueberfaelligeAlarmieren: (jetzt: Date, alarmieren: (mail: GescheiterteMail) => void) => Promise<void>;
  abgelaufeneLoeschen: (jetzt: Date) => Promise<void>;
}

export interface KundenmailDienste {
  ablage: KundenmailAblage;
  mailer: { sendMail: (mail: { to: string; subject: string; text: string; html: string | null; anhang: Anhang | null; idempotencyKey: string }) => Promise<unknown> } | null;
  alarmieren: (alarm: { prefix: string; detail: string }) => void;
  accounts: {
    accountByTenant: (tenantId: string) => Promise<{ email?: string | null } | null | undefined>;
    hatKonto: (tenantId: string) => Promise<boolean>;
  };
}

interface Inhalt {
  empfaenger: string;
  betreff: string;
  text: string;
  html: string | null;
  anhang: Anhang | null;
}

export const ALARM_PRAEFIX = "[Hermes] Kundenmail nicht zugestellt: ";

const ANLASS_UNBEKANNT = "anlass_unbekannt";
const KEIN_EMPFAENGER = "KEIN_EMPFAENGER";
const EMPFAENGER_UNEINDEUTIG = "EMPFAENGER_UNEINDEUTIG";
const EMPFAENGER_AUS_LASTTEST = "EMPFAENGER_AUS_LASTTEST";
const ENDGUELTIG: ReadonlySet<string> = new Set([ANLASS_UNBEKANNT, KEIN_EMPFAENGER, EMPFAENGER_AUS_LASTTEST]);

const ANTWORT = z.object({ messageId: z.string() });

async function empfaengerVon({ accounts }: KundenmailDienste, tenantId: string): Promise<string> {
  const adresse = (await accounts.accountByTenant(tenantId))?.email;
  if (adresse) return adresse;
  if (await accounts.hatKonto(tenantId)) {
    throw Object.assign(new Error("Empfänger nicht eindeutig"), { code: EMPFAENGER_UNEINDEUTIG });
  }
  throw Object.assign(new Error("Kein Empfänger"), { code: KEIN_EMPFAENGER });
}

async function inhaltVon(dienste: KundenmailDienste, auftrag: OffeneKundenmail): Promise<Inhalt> {
  const { empfaenger, betreff, text, html, anhang } = auftrag;
  if (empfaenger && betreff && text) return { empfaenger, betreff, text, html, anhang };
  const vorlage = VORLAGEN[auftrag.anlass];
  if (!vorlage) throw Object.assign(new Error("Anlass unbekannt"), { code: ANLASS_UNBEKANNT });
  const adresse = await empfaengerVon(dienste, auftrag.tenantId);
  const mail = vorlage(auftrag);
  const inhalt = { empfaenger: adresse, betreff: mail.subject, text: mail.text, html: mail.html, anhang: mail.anhang };
  await dienste.ablage.festschreiben(auftrag, inhalt);
  return inhalt;
}

function anbieterKennung(antwort: unknown): string | null {
  const gelesen = ANTWORT.safeParse(antwort);
  return gelesen.success ? gelesen.data.messageId : null;
}

async function verschicken(dienste: KundenmailDienste, auftrag: OffeneKundenmail): Promise<void> {
  const { ablage, mailer } = dienste;
  if (!mailer) throw Object.assign(new Error("Mailversand nicht eingerichtet"), { code: "mail_not_configured" });
  const { empfaenger, betreff, text, html, anhang } = await inhaltVon(dienste, auftrag);
  if (await ablage.istEntfallen(auftrag)) return;
  const antwort = await mailer.sendMail({
    to: empfaenger,
    subject: betreff,
    text,
    html,
    anhang,
    idempotencyKey: `kundenmail-${auftrag.id}`,
  });
  await ablage.alsVersendetMerken(auftrag, jetztDatum(), anbieterKennung(antwort));
}

function alarmiere({ alarmieren }: KundenmailDienste, { id, tenantId, anlass }: GescheiterteMail, zusatz = ""): void {
  alarmieren({ prefix: ALARM_PRAEFIX, detail: `id=${id} tenant=${tenantId} anlass=${anlass}${zusatz}` });
}

async function ablegen(dienste: KundenmailDienste, mail: OffeneKundenmail, grund: string): Promise<void> {
  const { zuAlarmieren } = await dienste.ablage.ablegen(mail, grund, jetztDatum());
  if (zuAlarmieren && grund !== EMPFAENGER_AUS_LASTTEST) alarmiere(dienste, mail, ` grund=${grund}`);
}

export async function kundenmailLauf(dienste: KundenmailDienste): Promise<void> {
  const { ablage } = dienste;
  let offen = await ablage.naechsteOffene(jetztDatum());
  while (offen) {
    try {
      await verschicken(dienste, offen);
    } catch (err) {
      const grund = fehlerKennung(err);
      console.error(`[kundenmail] Versand fehlgeschlagen id=${offen.id}: ${grund}`);
      if (ENDGUELTIG.has(grund)) await ablegen(dienste, offen, grund);
    }
    offen = await ablage.naechsteOffene(jetztDatum());
  }
  await ablage.ueberfaelligeAlarmieren(jetztDatum(), (mail) => { alarmiere(dienste, mail); });
  await ablage.abgelaufeneLoeschen(jetztDatum());
}
