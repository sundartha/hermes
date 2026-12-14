import { findPlan } from "../plans.ts";
import { speicherBereiche } from "../store.js";
import { fehlerKennung } from "./cancellation-mail.ts";

const AUDIT_ACTION = Object.freeze({
  MAIL_SENT: "abo_bestaetigung_mail_sent",
  MAIL_SEND_FAILED: "abo_bestaetigung_mail_send_failed",
  MAIL_SEND_SKIPPED: "abo_bestaetigung_mail_send_skipped",
});

const CENTS_PER_EURO = 100;
const NACHKOMMASTELLEN = 2;
const MINUTE_ENDE = 16;

const WORTLAUT_DE =
  "Ich verlange ausdrücklich, dass Sundartha vor Ablauf der Widerrufsfrist mit der Leistung beginnt. " +
  "Mir ist bekannt, dass ich bei Widerruf einen anteiligen Wertersatz für die bis dahin erbrachte Leistung zahle " +
  "und mein Widerrufsrecht bei vollständiger Erfüllung erlischt.";
const WORTLAUT_EN =
  "I expressly request that Sundartha begins providing the service before the withdrawal period expires. " +
  "I understand that if I withdraw, I must pay a proportionate amount for the service provided up to that point, " +
  "and that my right of withdrawal expires once the service has been fully performed.";

interface MailAngaben {
  tarif: string;
  preis: string;
  zeitpunkt: string;
  version: string;
  wortlaut: string;
  publicUrl: string;
}

interface Vorlage {
  betreff: string;
  dezimalzeichen: string;
  proMonat: string;
  zeilen: (angaben: MailAngaben) => string[];
}

const DEUTSCH: Vorlage = {
  betreff: "Bestätigung deiner Buchung und deiner Zustimmung zum Leistungsbeginn",
  dezimalzeichen: ",",
  proMonat: "pro Monat",
  zeilen: ({ tarif, preis, zeitpunkt, version, wortlaut, publicUrl }) => [
    "Hallo,",
    "",
    "vielen Dank für deine Buchung. Hiermit bestätigen wir deinen Vertrag auf einem dauerhaften Datenträger.",
    "",
    `Tarif: ${tarif}`,
    `Preis: ${preis}`,
    "",
    "Deine ausdrückliche Zustimmung zum Leistungsbeginn vor Ablauf der Widerrufsfrist, " +
      `erteilt am ${zeitpunkt} (Textfassung ${version}):`,
    "",
    `„${wortlaut}“`,
    "",
    `AGB und Widerrufsbelehrung: ${publicUrl}/agb`,
    "",
    "Viele Grüße",
    "Sundartha — Anbieter des Telefon-Assistenten Hermes",
    `Anbieterangaben: ${publicUrl}/impressum`,
  ],
};

const ENGLISCH: Vorlage = {
  betreff: "Confirmation of your booking and your consent to the start of service",
  dezimalzeichen: ".",
  proMonat: "per month",
  zeilen: ({ tarif, preis, zeitpunkt, version, wortlaut, publicUrl }) => [
    "Hello,",
    "",
    "Thank you for your booking. We hereby confirm your contract on a durable medium.",
    "",
    `Plan: ${tarif}`,
    `Price: ${preis}`,
    "",
    "Your express consent to the start of service before the withdrawal period expires, " +
      `given on ${zeitpunkt} (text version ${version}):`,
    "",
    `“${wortlaut}”`,
    "",
    `Terms and cancellation policy: ${publicUrl}/agb`,
    "",
    "Kind regards",
    "Sundartha — provider of the phone assistant Hermes",
    `Provider information: ${publicUrl}/impressum`,
  ],
};

const FASSUNGEN: Readonly<Record<string, { vorlage: Vorlage; wortlaut: string }>> = Object.freeze({
  "widerruf-beginn-v1": { vorlage: DEUTSCH, wortlaut: WORTLAUT_DE },
  "widerruf-beginn-v1-de": { vorlage: DEUTSCH, wortlaut: WORTLAUT_DE },
  "widerruf-beginn-v1-en": { vorlage: ENGLISCH, wortlaut: WORTLAUT_EN },
});

interface Logger {
  warn: (message: string) => void;
}

interface AuditStore {
  record: (entry: { tenantId: string; action: string; detail: string | null }) => Promise<unknown>;
}

interface Mailer {
  sendMail: (message: { to: string; subject: string; text: string }) => Promise<unknown>;
}

interface Accounts {
  accountByTenant: (tenantId: string) => Promise<{ email?: string | null } | null | undefined>;
}

interface Bereiche {
  konto: {
    tenantSubscription: (tenantId: string) => Promise<{ subscriptionId?: string | null; planSlug?: string | null }>;
  };
  widerruf: {
    tenantWiderrufBeginn: (tenantId: string) => Promise<{ at: string; version: string } | null>;
    bestaetigtesAbo: (tenantId: string) => Promise<string | null>;
    bestaetigungMarkieren: (tenantId: string, subscriptionId: string) => Promise<unknown>;
  };
}

interface Deps {
  store: unknown;
  mailer: Mailer | null | undefined;
  accounts: Accounts;
  config: { server: { publicUrl: string } };
  auditStore: AuditStore;
  tenantId: string;
}

function preisText({ dezimalzeichen, proMonat }: Vorlage, amountCents: number, currency: string): string {
  const betrag = (amountCents / CENTS_PER_EURO).toFixed(NACHKOMMASTELLEN).replace(".", dezimalzeichen);
  return `${betrag} ${currency.toUpperCase()} ${proMonat}`;
}

function zeitpunktText(at: string): string {
  return `${new Date(at).toISOString().slice(0, MINUTE_ENDE).replace("T", " ")} UTC`;
}

async function auslassen(auditStore: AuditStore, tenantId: string, reason: string): Promise<void> {
  await auditStore.record({ tenantId, action: AUDIT_ACTION.MAIL_SEND_SKIPPED, detail: `reason=${reason}` });
}

async function vorbereiten({ store, config, tenantId }: Deps): Promise<{ betreff: string; text: string; subscriptionId: string } | "unknown_text_version" | null> {
  const bereiche: Bereiche = speicherBereiche(store);
  const { subscriptionId, planSlug } = await bereiche.konto.tenantSubscription(tenantId);
  const plan = findPlan(planSlug ?? "");
  if (!subscriptionId || !plan) return null;
  if ((await bereiche.widerruf.bestaetigtesAbo(tenantId)) === subscriptionId) return null;
  const beginn = await bereiche.widerruf.tenantWiderrufBeginn(tenantId);
  if (!beginn) return null;
  const fassung = FASSUNGEN[beginn.version];
  if (!fassung) return "unknown_text_version";
  const { vorlage, wortlaut } = fassung;
  const text = vorlage
    .zeilen({
      tarif: plan.name,
      preis: preisText(vorlage, plan.amountCents, plan.currency),
      zeitpunkt: zeitpunktText(beginn.at),
      version: beginn.version,
      wortlaut,
      publicUrl: config.server.publicUrl,
    })
    .join("\n");
  return { betreff: vorlage.betreff, text, subscriptionId };
}

async function senden(deps: Deps): Promise<void> {
  const { store, mailer, accounts, auditStore, tenantId } = deps;
  const vorbereitet = await vorbereiten(deps);
  if (!vorbereitet) return;
  if (vorbereitet === "unknown_text_version") return auslassen(auditStore, tenantId, vorbereitet);
  if (!mailer) return auslassen(auditStore, tenantId, "smtp_not_configured");
  const account = await accounts.accountByTenant(tenantId);
  if (!account?.email) return auslassen(auditStore, tenantId, "no_address");
  try {
    await mailer.sendMail({ to: account.email, subject: vorbereitet.betreff, text: vorbereitet.text });
  } catch {
    await auditStore.record({ tenantId, action: AUDIT_ACTION.MAIL_SEND_FAILED, detail: "reason=provider_error" });
    return;
  }
  const bereiche: Bereiche = speicherBereiche(store);
  try {
    await auditStore.record({ tenantId, action: AUDIT_ACTION.MAIL_SENT, detail: null });
  } finally {
    await bereiche.widerruf.bestaetigungMarkieren(tenantId, vorbereitet.subscriptionId);
  }
}

export async function sendeAboBestaetigung({ logger = console, ...deps }: Deps & { logger?: Logger }): Promise<void> {
  try {
    await senden(deps);
  } catch (err) {
    logger.warn(
      `[abo-bestaetigung-mail] Bestaetigung nicht abgeschlossen tenant=${deps.tenantId}: ${fehlerKennung(err)}`,
    );
  }
}
