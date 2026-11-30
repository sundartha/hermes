import { findPlan } from "../plans.ts";
import { speicherBereiche } from "../store.js";

const AUDIT_ACTION = Object.freeze({
  MAIL_SENT: "abo_bestaetigung_mail_sent",
  MAIL_SEND_FAILED: "abo_bestaetigung_mail_send_failed",
  MAIL_SEND_SKIPPED: "abo_bestaetigung_mail_send_skipped",
});

const SUBJECT = "Bestätigung Ihrer Buchung und Ihrer Zustimmung zum Leistungsbeginn";

const CENTS_PER_EURO = 100;
const MINUTE_ENDE = 16;

const WORTLAUT: Readonly<Record<string, string>> = Object.freeze({
  "widerruf-beginn-v1":
    "Ich verlange ausdrücklich, dass Sundartha vor Ablauf der Widerrufsfrist mit der Leistung beginnt. " +
    "Mir ist bekannt, dass ich bei Widerruf einen anteiligen Wertersatz für die bis dahin erbrachte Leistung zahle " +
    "und mein Widerrufsrecht bei vollständiger Erfüllung erlischt.",
});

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

function preisText(amountCents: number, currency: string): string {
  const betrag = (amountCents / CENTS_PER_EURO).toFixed(2).replace(".", ",");
  return `${betrag} ${currency.toUpperCase()} pro Monat`;
}

function zeitpunktText(at: string): string {
  return `${new Date(at).toISOString().slice(0, MINUTE_ENDE).replace("T", " ")} UTC`;
}

export function buildAboBestaetigungText({
  tarif,
  preis,
  at,
  version,
  wortlaut,
  publicUrl,
}: {
  tarif: string;
  preis: string;
  at: string;
  version: string;
  wortlaut: string;
  publicUrl: string;
}): string {
  return [
    "Hallo,",
    "",
    "vielen Dank für Ihre Buchung. Hiermit bestätigen wir Ihren Vertrag auf einem dauerhaften Datenträger.",
    "",
    `Tarif: ${tarif}`,
    `Preis: ${preis}`,
    "",
    "Ihre ausdrückliche Zustimmung zum Leistungsbeginn vor Ablauf der Widerrufsfrist, " +
      `erteilt am ${zeitpunktText(at)} (Textfassung ${version}):`,
    "",
    `„${wortlaut}“`,
    "",
    `AGB und Widerrufsbelehrung: ${publicUrl}/agb`,
    "",
    "Mit freundlichen Grüßen",
    "Sundartha — Anbieter des Telefon-Assistenten Hermes",
    `Anbieterangaben: ${publicUrl}/impressum`,
  ].join("\n");
}

async function auslassen(auditStore: AuditStore, tenantId: string, reason: string): Promise<void> {
  await auditStore.record({ tenantId, action: AUDIT_ACTION.MAIL_SEND_SKIPPED, detail: `reason=${reason}` });
}

async function senden({ store, mailer, accounts, config, auditStore, tenantId }: Deps): Promise<void> {
  const bereiche: Bereiche = speicherBereiche(store);
  const { subscriptionId, planSlug } = await bereiche.konto.tenantSubscription(tenantId);
  const plan = planSlug ? findPlan(planSlug) : null;
  if (!subscriptionId || !plan) return;
  if ((await bereiche.widerruf.bestaetigtesAbo(tenantId)) === subscriptionId) return;
  const beginn = await bereiche.widerruf.tenantWiderrufBeginn(tenantId);
  if (!beginn) return;
  const wortlaut = WORTLAUT[beginn.version];
  if (!wortlaut) return auslassen(auditStore, tenantId, "unknown_text_version");
  if (!mailer) return auslassen(auditStore, tenantId, "smtp_not_configured");
  const account = await accounts.accountByTenant(tenantId);
  if (!account?.email) return auslassen(auditStore, tenantId, "no_address");
  const text = buildAboBestaetigungText({
    tarif: plan.name,
    preis: preisText(plan.amountCents, plan.currency),
    at: beginn.at,
    version: beginn.version,
    wortlaut,
    publicUrl: config.server.publicUrl,
  });
  try {
    await mailer.sendMail({ to: account.email, subject: SUBJECT, text });
  } catch {
    await auditStore.record({ tenantId, action: AUDIT_ACTION.MAIL_SEND_FAILED, detail: "reason=provider_error" });
    return;
  }
  await bereiche.widerruf.bestaetigungMarkieren(tenantId, subscriptionId);
  await auditStore.record({ tenantId, action: AUDIT_ACTION.MAIL_SENT, detail: null });
}

export async function sendeAboBestaetigung(deps: Deps): Promise<void> {
  try {
    await senden(deps);
  } catch {
    return;
  }
}
