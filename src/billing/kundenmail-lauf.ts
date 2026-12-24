import { z } from "zod";
import { jetztDatum } from "../utils/zeitquelle.ts";
import { fehlerKennung } from "./cancellation-mail.ts";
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
}

export interface KundenmailAblage {
  vormerken: (auftrag: KundenmailAuftrag) => Promise<void>;
  istEntfallen: (id: string) => Promise<boolean>;
  naechsteOffene: (jetzt: Date) => Promise<OffeneKundenmail | null>;
  festschreiben: (id: string, inhalt: Inhalt) => Promise<void>;
  alsVersendetMerken: (id: string, jetzt: Date, anbieterKennung: string | null) => Promise<void>;
  ueberfaelligeAlarmieren: (jetzt: Date) => Promise<{ id: string; tenantId: string; anlass: string }[]>;
  abgelaufeneLoeschen: (jetzt: Date) => Promise<void>;
}

export interface KundenmailDienste {
  ablage: KundenmailAblage;
  mailer: { sendMail: (mail: { to: string; subject: string; text: string; html: string | null; idempotencyKey: string }) => Promise<unknown> } | null;
  alarmieren: (alarm: { prefix: string; detail: string }) => void;
  accounts: { accountByTenant: (tenantId: string) => Promise<{ email?: string | null } | null | undefined> };
}

interface Inhalt {
  empfaenger: string;
  betreff: string;
  text: string;
  html: string | null;
}

export const ALARM_PRAEFIX = "[Hermes] Kundenmail nicht zugestellt: ";

const ANTWORT = z.object({ messageId: z.string() });

async function inhaltVon({ ablage, accounts }: KundenmailDienste, auftrag: OffeneKundenmail): Promise<Inhalt> {
  const { id, empfaenger, betreff, text, html } = auftrag;
  if (empfaenger && betreff && text) return { empfaenger, betreff, text, html };
  const vorlage = VORLAGEN[auftrag.anlass];
  if (!vorlage) throw Object.assign(new Error("Anlass unbekannt"), { code: "anlass_unbekannt" });
  const adresse = (await accounts.accountByTenant(auftrag.tenantId))?.email;
  if (!adresse) throw Object.assign(new Error("Kein Empfänger"), { code: "KEIN_EMPFAENGER" });
  const mail = vorlage(auftrag);
  const inhalt = { empfaenger: adresse, betreff: mail.subject, text: mail.text, html: mail.html };
  await ablage.festschreiben(id, inhalt);
  return inhalt;
}

function anbieterKennung(antwort: unknown): string | null {
  const gelesen = ANTWORT.safeParse(antwort);
  return gelesen.success ? gelesen.data.messageId : null;
}

async function verschicken(dienste: KundenmailDienste, auftrag: OffeneKundenmail): Promise<void> {
  const { ablage, mailer } = dienste;
  if (!mailer) throw Object.assign(new Error("Mailversand nicht eingerichtet"), { code: "mail_not_configured" });
  const { empfaenger, betreff, text, html } = await inhaltVon(dienste, auftrag);
  if (await ablage.istEntfallen(auftrag.id)) return;
  const antwort = await mailer.sendMail({
    to: empfaenger,
    subject: betreff,
    text,
    html,
    idempotencyKey: `kundenmail-${auftrag.id}`,
  });
  await ablage.alsVersendetMerken(auftrag.id, jetztDatum(), anbieterKennung(antwort));
}

export async function kundenmailLauf(dienste: KundenmailDienste): Promise<void> {
  const { ablage } = dienste;
  let offen = await ablage.naechsteOffene(jetztDatum());
  while (offen) {
    try {
      await verschicken(dienste, offen);
    } catch (err) {
      console.error(`[kundenmail] Versand fehlgeschlagen id=${offen.id}: ${fehlerKennung(err)}`);
    }
    offen = await ablage.naechsteOffene(jetztDatum());
  }
  for (const { id, tenantId, anlass } of await ablage.ueberfaelligeAlarmieren(jetztDatum())) {
    dienste.alarmieren({ prefix: ALARM_PRAEFIX, detail: `id=${id} tenant=${tenantId} anlass=${anlass}` });
  }
  await ablage.abgelaufeneLoeschen(jetztDatum());
}
