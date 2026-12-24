import { z } from "zod";
import type { kundenzustandAus, nacheinanderJeSchluessel, SperreStore, tarifZuPreis } from "../billing/eingang.ts";
import { KUNDENZUSTAND } from "../begriffe/abrechnung.ts";
import { normalizeEmail } from "./web-auth.js";

const KAUF_OHNE_KONTO = z.object({ metadata: z.object({ kauf_ohne_konto: z.literal("1"), zustimmung_am: z.string().optional() }) });
const KAEUFER = z.object({ customer_details: z.object({ email: z.string().min(1), name: z.string().nullish() }) });
const FREMD = Object.freeze({ fremd: true });
const BEZAHLT: ReadonlySet<string> = new Set([KUNDENZUSTAND.AKTIV, KUNDENZUSTAND.ZAHLUNG_OFFEN]);

interface Nutzer {
  id: string;
  external_id?: string | null | undefined;
}

interface Abhaengigkeiten {
  store: SperreStore & { findTenantByCustomer: (kunde: string) => Promise<{ id: string } | null | undefined> };
  billing: {
    listCompletedCheckoutSessions: (kunde: string) => Promise<unknown[]>;
    listCustomerSubscriptions: (kunde: string) => Promise<unknown[]>;
  };
  accounts: {
    mandantZurEmail: (email: string) => Promise<string | null>;
    kontoAusKauf: (kauf: { sub: string; email: string; stripeKunde: string; sprache: string }) => Promise<{ tenantId: string } | null>;
  };
  workos: {
    createUser: (angaben: { email: string; firstName: string | undefined; lastName: string | undefined; externalId: string }) => Promise<Nutzer | null>;
    userByExternalId: (kennung: string) => Promise<Nutzer | null>;
    usersByEmail: (email: string) => Promise<Nutzer[]>;
  };
  abrechnung: {
    kundenzustandAus: typeof kundenzustandAus;
    nacheinanderJeSchluessel: typeof nacheinanderJeSchluessel;
    tarifZuPreis: typeof tarifZuPreis;
  };
  config: Parameters<typeof tarifZuPreis>[0];
  applyTenantIdentity: (tenant: string, name: { firstName: string | undefined; lastName: string | undefined }) => Promise<void>;
}

interface Kauf {
  kunde: string;
  abo: string | null;
  sprache: string;
  email: string;
  firstName: string | undefined;
  lastName: string | undefined;
}

async function bezahltenKaufLesen({ billing, abrechnung, config }: Abhaengigkeiten, kunde: string): Promise<Kauf | null> {
  const sitzungen = await billing.listCompletedCheckoutSessions(kunde);
  const sitzung = sitzungen.find((eine) => KAUF_OHNE_KONTO.safeParse(eine).success);
  if (!sitzung) return null;
  const abos = await billing.listCustomerSubscriptions(kunde);
  const zustand = abrechnung.kundenzustandAus(abos, { tarifZuPreis: abrechnung.tarifZuPreis(config), kennungInKopie: null });
  if (zustand.ergebnis === KUNDENZUSTAND.BEENDET) return null;
  if (!BEZAHLT.has(zustand.ergebnis)) throw new Error(`Kauf noch nicht eindeutig kunde=${kunde} abo=${zustand.ergebnis}`);
  if (!KAUF_OHNE_KONTO.parse(sitzung).metadata.zustimmung_am) {
    console.warn(`[kauf-konto] bezahlt ohne festgehaltene Zustimmung kunde=${kunde} abo=${String(zustand.aboKennung)}`);
  }
  const { email, name } = KAEUFER.parse(sitzung).customer_details;
  const [vorname, ...rest] = (name ?? "").trim().split(/\s+/);
  return {
    kunde,
    abo: zustand.aboKennung,
    sprache: zustand.sprache,
    email: String(normalizeEmail(email)),
    firstName: vorname === "" ? undefined : vorname,
    lastName: rest.length > 0 ? rest.join(" ") : undefined,
  };
}

async function nutzerSuchen({ store, accounts, workos }: Abhaengigkeiten, { kunde, email }: Kauf) {
  const eigener = await workos.userByExternalId(kunde);
  if (eigener) return { nutzer: eigener };
  const treffer = await workos.usersByEmail(email);
  const vergeben = await accounts.mandantZurEmail(email);
  const gekauft = await store.findTenantByCustomer(kunde);
  if (gekauft) return { mandant: gekauft.id };
  const inzwischenAngelegt = treffer.find((nutzer) => nutzer.external_id === kunde);
  if (inzwischenAngelegt) return { nutzer: inzwischenAngelegt };
  return treffer.length > 0 || vergeben !== null ? FREMD : null;
}

async function nutzerBestimmen(deps: Abhaengigkeiten, kauf: Kauf) {
  const bekannt = await nutzerSuchen(deps, kauf);
  if (bekannt) return bekannt;
  const { kunde, email, firstName, lastName } = kauf;
  const neu = await deps.workos.createUser({ email, firstName, lastName, externalId: kunde });
  if (neu) return { nutzer: neu };
  const nachAblehnung = await nutzerSuchen(deps, kauf);
  if (nachAblehnung) return nachAblehnung;
  throw new Error(`WorkOS legt den Nutzer nicht an kunde=${kunde}`);
}

async function kontoEintragen(deps: Abhaengigkeiten, kauf: Kauf): Promise<{ id: string } | null> {
  const wer = await nutzerBestimmen(deps, kauf);
  if ("mandant" in wer) return { id: wer.mandant };
  const { kunde, email, sprache, firstName, lastName } = kauf;
  const konto = "fremd" in wer ? null : await deps.accounts.kontoAusKauf({ sub: wer.nutzer.id, email, stripeKunde: kunde, sprache });
  if (!konto) {
    console.warn(`[kauf-konto] kein Konto aus dem Kauf, E-Mail oder Mandant ist schon vergeben kunde=${kunde} abo=${String(kauf.abo)}`);
    return null;
  }
  await deps.applyTenantIdentity(konto.tenantId, { firstName, lastName });
  return { id: konto.tenantId };
}

export function makeKaufKonto(deps: Abhaengigkeiten) {
  return async function mandantFuerStripeKunde(kunde: string): Promise<{ id: string } | null> {
    const bekannt = await deps.store.findTenantByCustomer(kunde);
    if (bekannt) return bekannt;
    return deps.abrechnung.nacheinanderJeSchluessel(deps.store, `kauf:${kunde}`, async () => {
      const inzwischen = await deps.store.findTenantByCustomer(kunde);
      if (inzwischen) return inzwischen;
      const kauf = await bezahltenKaufLesen(deps, kunde);
      return kauf ? kontoEintragen(deps, kauf) : null;
    });
  };
}
