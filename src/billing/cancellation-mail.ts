import { findPlan } from "../begriffe/plans.ts";
import { speicherBereiche } from "../store.js";
import { MS_PER_SECOND } from "../utils/timer.ts";
import { seitenSprache, type Seitensprache } from "./subscribe.ts";
import { fehlerText } from "../utils/fehler-text.ts";

const AUDIT_ACTION = Object.freeze({
  MAIL_SENT: "cancellation_mail_sent",
  MAIL_SEND_FAILED: "cancellation_mail_send_failed",
  MAIL_SEND_SKIPPED: "cancellation_mail_send_skipped",
});

const ZEITZONE = "Europe/Berlin";
const FORMAT_LOCALE = { de: "de-DE", en: "en-GB" } as const;

export function datumFormat(sprache: Seitensprache, mitUhrzeit: boolean): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat(FORMAT_LOCALE[sprache], {
    timeZone: ZEITZONE,
    dateStyle: "medium",
    ...(mitUhrzeit ? { timeStyle: "short" as const } : {}),
  });
}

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

interface Store {
  cancellationMailPending: (tenantId: string) => {
    pending: boolean;
    receivedAt: string | number;
    sprache?: string | null;
  };
  tenantSubscription: (tenantId: string) => {
    planSlug?: string | null;
    currentPeriodEnd?: number | null;
    cancelAtPeriodEnd?: boolean | null;
  };
  setCancellationMailPending: (tenantId: string, patch: { pending: boolean; receivedAt?: string; sprache?: string }) => unknown;
  tenantsPendingCancellationMail: () => { id: string }[];
}

interface Bereiche {
  konto: { tenantSubscription: (tenantId: string) => Promise<ReturnType<Store["tenantSubscription"]>> };
  kuendigung: {
    cancellationMailPending: (tenantId: string) => Promise<ReturnType<Store["cancellationMailPending"]>>;
    setCancellationMailPending: (tenantId: string, patch: { pending: boolean; receivedAt?: string; sprache?: string }) => Promise<unknown>;
    tenantsPendingCancellationMail: () => Promise<{ id: string }[]>;
  };
}

interface Config {
  server: { publicUrl: string };
}

interface SendDeps {
  store: Store;
  mailer: Mailer | null | undefined;
  accounts: Accounts;
  config: Config;
  auditStore: AuditStore;
  logger: Logger;
}

function kennungText(wert: unknown): string {
  return typeof wert === "string" || typeof wert === "number" ? String(wert) : "";
}

export function fehlerKennung(err: unknown): string {
  const felder = typeof err === "object" && err !== null ? err : {};
  const code = "code" in felder ? felder.code : undefined;
  const name = "name" in felder ? felder.name : undefined;
  return kennungText(code) || kennungText(name) || "error";
}

interface MailVorlage {
  subject: string;
  fallbackPlan: string;
  fallbackEnde: string;
  receivedText: (zeit: string) => string;
  text: (teile: { receivedText: string; planName: string; effectiveText: string; impressumUrl: string }) => string[];
}

const DEUTSCH: MailVorlage = {
  subject: "Bestätigung deiner Kündigung",
  fallbackPlan: "dein Tarif",
  fallbackEnde: "dem Ende des laufenden Abrechnungszeitraums",
  receivedText: (zeit) => `${zeit} Uhr`,
  text: ({ receivedText, planName, effectiveText, impressumUrl }) => [
    "Hallo,",
    "",
    `hiermit bestätigen wir den Eingang deiner Kündigung vom ${receivedText}.`,
    "",
    `Gekündigter Vertrag: ${planName}`,
    "",
    "Es handelt sich um eine ordentliche Kündigung zum Ende des laufenden " +
      `Abrechnungszeitraums. Die Kündigung wird wirksam zum ${effectiveText}.`,
    "",
    "Bis zu diesem Zeitpunkt kannst du den Dienst unverändert weiter nutzen.",
    "",
    "Viele Grüße",
    "Sundartha — Anbieter des Telefon-Assistenten Hermes",
    `Anbieterangaben: ${impressumUrl}`,
  ],
};

const ENGLISCH: MailVorlage = {
  subject: "Confirmation of your cancellation",
  fallbackPlan: "your plan",
  fallbackEnde: "the end of the current billing period",
  receivedText: (zeit) => `${zeit} (Berlin time)`,
  text: ({ receivedText, planName, effectiveText, impressumUrl }) => [
    "Hello,",
    "",
    `We hereby confirm receipt of your cancellation of ${receivedText}.`,
    "",
    `Cancelled contract: ${planName}`,
    "",
    "This is an ordinary cancellation at the end of the current billing period. " +
      `It takes effect on ${effectiveText}.`,
    "",
    "Until then, you can continue to use the service as before.",
    "",
    "Kind regards",
    "Sundartha — provider of the phone assistant Hermes",
    `Provider information: ${impressumUrl}`,
  ],
};

export function buildCancellationMailText({
  planSlug,
  currentPeriodEnd,
  receivedAt,
  publicUrl,
  sprache,
}: {
  planSlug?: string | null | undefined;
  currentPeriodEnd?: number | null | undefined;
  receivedAt: string | number;
  publicUrl: string;
  sprache?: unknown;
}): { subject: string; text: string } {
  const seite = seitenSprache(sprache);
  const vorlage = seite === "de" ? DEUTSCH : ENGLISCH;
  const planName = (planSlug == null ? null : findPlan(planSlug))?.name ?? planSlug ?? vorlage.fallbackPlan;
  const receivedText = vorlage.receivedText(datumFormat(seite, true).format(new Date(receivedAt)));
  const effectiveText =
    currentPeriodEnd != null
      ? datumFormat(seite, false).format(new Date(currentPeriodEnd * MS_PER_SECOND))
      : vorlage.fallbackEnde;
  const impressumUrl = `${publicUrl}/impressum`;
  const text = vorlage.text({ receivedText, planName, effectiveText, impressumUrl }).join("\n");
  return { subject: vorlage.subject, text };
}

async function attemptSend({
  store,
  mailer,
  accounts,
  auditStore,
  logger,
  config,
  tenantId,
}: SendDeps & { tenantId: string }): Promise<boolean> {
  const bereiche: Bereiche = speicherBereiche(store);
  const { pending, receivedAt, sprache } = await bereiche.kuendigung.cancellationMailPending(tenantId);
  if (!pending) return false;

  const { planSlug, currentPeriodEnd, cancelAtPeriodEnd } = await bereiche.konto.tenantSubscription(tenantId);
  if (cancelAtPeriodEnd === false) return true;

  if (!mailer) {
    logger.warn(`[cancellation-mail] SMTP nicht konfiguriert - Bestaetigung offen tenant=${tenantId}`);
    await auditStore.record({
      tenantId,
      action: AUDIT_ACTION.MAIL_SEND_SKIPPED,
      detail: "reason=smtp_not_configured",
    });
    return true;
  }

  const account = await accounts.accountByTenant(tenantId);
  if (!account?.email) {
    logger.warn(`[cancellation-mail] keine Empfaengeradresse hinterlegt - Bestaetigung offen tenant=${tenantId}`);
    await auditStore.record({
      tenantId,
      action: AUDIT_ACTION.MAIL_SEND_SKIPPED,
      detail: "reason=no_address",
    });
    return true;
  }

  const { subject, text } = buildCancellationMailText({
    planSlug,
    currentPeriodEnd,
    receivedAt,
    publicUrl: config.server.publicUrl,
    sprache,
  });

  try {
    await mailer.sendMail({ to: account.email, subject, text });
  } catch (err) {
    logger.warn(
      `[cancellation-mail] Versand fehlgeschlagen tenant=${tenantId}: ${fehlerKennung(err)}`,
    );
    await auditStore.record({
      tenantId,
      action: AUDIT_ACTION.MAIL_SEND_FAILED,
      detail: "reason=provider_error",
    });
    return true;
  }

  await bereiche.kuendigung.setCancellationMailPending(tenantId, { pending: false });
  await auditStore.record({ tenantId, action: AUDIT_ACTION.MAIL_SENT, detail: null });
  return false;
}

export async function attemptCancellationMailConfirm({
  store,
  mailer,
  accounts,
  config,
  auditStore = { record: () => Promise.resolve() },
  logger = console,
  tenantId,
}: Omit<SendDeps, "auditStore" | "logger"> & {
  auditStore?: AuditStore;
  logger?: Logger;
  tenantId: string;
}): Promise<boolean> {
  try {
    return await attemptSend({ store, mailer, accounts, auditStore, logger, config, tenantId });
  } catch (err) {
    logger.warn(`[cancellation-mail] Aufraeumen fehlgeschlagen tenant=${tenantId}: ${fehlerText(err)}`);
    return true;
  }
}

export async function runCancellationMailSweep({
  store,
  mailer,
  accounts,
  config,
  auditStore,
  logger = console,
}: Omit<SendDeps, "logger"> & { logger?: Logger }): Promise<{ attempted: number }> {
  const bereiche: Bereiche = speicherBereiche(store);
  const pending = await bereiche.kuendigung.tenantsPendingCancellationMail();
  for (const tenant of pending) {
    await attemptCancellationMailConfirm({ store, mailer, accounts, config, auditStore, logger, tenantId: tenant.id });
  }
  return { attempted: pending.length };
}
