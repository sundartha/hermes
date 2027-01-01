import { fehlerText, umhuelleAnbieter } from "../utils/eingang.ts";

export const ORPHAN_OUTCOME = Object.freeze({
  DROPPED: "dropped",
  ALIVE: "alive",
  KEPT_LAST: "kept_last",
  LOOKUP_FAILED: "lookup_failed",
  ANCHOR_FIXED: "anchor_fixed",
});

interface Konto {
  sub: string;
  email: string;
}

interface Zeile extends Konto {
  tenantId: string;
  idpSubject: string | null;
}

interface Mandant {
  tenantId: string;
  idpSubject: string | null;
  accounts: Konto[];
}

interface Fund {
  tenantId: string;
  sub: string;
}

interface Bericht {
  apply: boolean;
  scanned: number;
  dropped: Fund[];
  alive: Fund[];
  keptLast: Fund[];
  anchors: (Fund & { previous: string | null })[];
  errors: { tenantId: string; reason: string }[];
}

interface Konten {
  accountsForOrphanReconcile: () => Promise<Zeile[]>;
  dropAccount: (sub: string) => Promise<unknown>;
  setIdpSubject: (tenantId: string, sub: string) => Promise<unknown>;
}

interface Nutzerverwaltung {
  userExists: (sub: string) => Promise<boolean>;
}

type Warner = Pick<Console, "warn">;

interface Abgleich {
  accounts: Konten;
  workos: Nutzerverwaltung;
  apply?: boolean;
  logger?: Warner;
}

interface MandantAbgleich extends Required<Abgleich> {
  tenant: Mandant;
  report: Bericht;
}

interface Einteilung {
  lookupFailed: boolean;
  living: Konto[];
  dead: Konto[];
}

function groupByTenant(rows: Zeile[]): Mandant[] {
  const byTenant = new Map<string, Mandant>();
  for (const row of rows) {
    const entry = byTenant.get(row.tenantId) ?? { tenantId: row.tenantId, idpSubject: row.idpSubject, accounts: [] };
    entry.accounts.push({ sub: row.sub, email: row.email });
    byTenant.set(row.tenantId, entry);
  }
  return [...byTenant.values()];
}

async function classifyAccounts(tenant: Mandant, workos: Nutzerverwaltung, logger: Warner): Promise<Einteilung> {
  const living: Konto[] = [];
  const dead: Konto[] = [];
  for (const account of tenant.accounts) {
    try {
      const exists = await workos.userExists(account.sub);
      (exists ? living : dead).push(account);
    } catch (err) {
      logger.warn(`[orphan-accounts] Abfrage fehlgeschlagen tenant=${tenant.tenantId}: ${fehlerText(err)}`);
      return { lookupFailed: true, living: [], dead: [] };
    }
  }
  return { lookupFailed: false, living, dead };
}

function splitDroppable(living: Konto[], dead: Konto[]): { droppable: Konto[]; kept: Konto[] } {
  if (living.length > 0) return { droppable: dead, kept: [] };
  return { droppable: dead.slice(1), kept: dead.slice(0, 1) };
}

function nextAnchor(survivors: Konto[], idpSubject: string | null): Konto | undefined {
  if (survivors.some((account) => account.sub === idpSubject)) return undefined;
  return survivors.at(-1);
}

async function reconcileTenant({ tenant, accounts, workos, apply, logger, report }: MandantAbgleich): Promise<void> {
  const { lookupFailed, living, dead } = await classifyAccounts(tenant, workos, logger);
  if (lookupFailed) {
    report.errors.push({ tenantId: tenant.tenantId, reason: ORPHAN_OUTCOME.LOOKUP_FAILED });
    return;
  }
  for (const account of living) report.alive.push({ tenantId: tenant.tenantId, sub: account.sub });

  const { droppable, kept } = splitDroppable(living, dead);
  for (const account of kept) report.keptLast.push({ tenantId: tenant.tenantId, sub: account.sub });
  for (const account of droppable) {
    report.dropped.push({ tenantId: tenant.tenantId, sub: account.sub });
    if (apply) await accounts.dropAccount(account.sub);
  }

  const anchor = nextAnchor([...living, ...kept], tenant.idpSubject);
  if (!anchor) return;
  report.anchors.push({
    tenantId: tenant.tenantId,
    sub: anchor.sub,
    previous: tenant.idpSubject,
  });
  if (apply) await accounts.setIdpSubject(tenant.tenantId, anchor.sub);
}

export async function reconcileOrphanAccounts({ accounts, workos, apply = false, logger = console }: Abgleich): Promise<Bericht> {
  const tenants = groupByTenant(await accounts.accountsForOrphanReconcile());
  const report: Bericht = { apply, scanned: tenants.length, dropped: [], alive: [], keptLast: [], anchors: [], errors: [] };
  const gemessenesWorkos = umhuelleAnbieter("workos", workos);
  for (const tenant of tenants) {
    await reconcileTenant({ tenant, accounts, workos: gemessenesWorkos, apply, logger, report });
  }
  return report;
}
