import { z } from "zod";
import type { GeleseneAbos, kundenzustandAus, nacheinanderJeSchluessel, SperreStore, tarifZuPreis } from "../billing/eingang.ts";
import { EMAIL_HINDERNIS } from "../begriffe/eingang.ts";
import { normalizeEmail } from "../utils/eingang.ts";
import { aboNachKauf, hatZustimmung, istBezahltOhneKonto, type KaeuferName, nameAus } from "./kauf-entscheidung.ts";

const ABO = z.object({ id: z.string().min(1) }).passthrough();
const MERKMALE = z.record(z.string(), z.string()).nullable();
const SITZUNG = z
  .object({ id: z.string().min(1), status: z.string(), subscription: ABO.nullish(), metadata: MERKMALE.transform((merkmale) => merkmale ?? {}) })
  .passthrough();
const SITZUNGEN = z.array(SITZUNG);
const KAEUFER = z.object({ customer_details: z.object({ email: z.string().min(1), name: z.string().nullish(), individual_name: z.string().nullish() }) });

const URSACHE = Object.freeze({ VERGEBEN: "konto_vergeben", ABO_UNKLAR: "abo_unklar", GESCHEITERT: "konto_gescheitert" });

class AboUnklar extends Error {}

const FREMDES_KONTO = Object.freeze({ vergeben: true } as const);

export type KaufErgebnis = { id: string; vergeben?: undefined; gelesen?: GeleseneAbos } | { id?: undefined; vergeben: true } | null;

type Sitzung = z.infer<typeof SITZUNG>;

interface Befund {
  ursache: (typeof URSACHE)[keyof typeof URSACHE];
  kunde: string;
  mandant?: string | null | undefined;
}

interface Nutzer {
  id: string;
  external_id?: string | null | undefined;
}

interface Abhaengigkeiten {
  store: SperreStore & {
    findTenantByCustomer: (kunde: string) => Promise<{ id: string } | null | undefined>;
    stripeAbgleich: { uhr: () => Promise<string> };
  };
  billing: {
    listCompletedCheckoutSessions: (kunde: string) => Promise<unknown[]>;
    setCheckoutSessionMetadata: (sitzung: string, metadata: Readonly<Record<string, string>>) => Promise<unknown>;
  };
  alarm: (vorfall: { schluessel: string; meldezeile: string }) => Promise<boolean>;
  accounts: {
    resolve: (sub: string) => Promise<{ tenantId: string } | null>;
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
  applyTenantIdentity: (tenant: string, name: KaeuferName) => Promise<void>;
}

interface BezahlterKauf {
  sitzung: Sitzung;
  gelesen: GeleseneAbos;
}

interface Kauf extends KaeuferName {
  kunde: string;
  sitzung: Sitzung;
  sprache: string;
  email: string;
}

const aboKennung = ({ subscription }: Sitzung): string => subscription?.id ?? "unbekannt";

async function kaufAlarmieren({ billing, alarm }: Abhaengigkeiten, sitzung: Sitzung, { ursache, kunde, mandant }: Befund): Promise<void> {
  const meldezeile =
    `[kauf-konto] bezahlter Kauf ohne Konto ursache=${ursache} kunde=${kunde} abo=${aboKennung(sitzung)}` +
    `${mandant ? ` mandant=${mandant}` : ""}, siehe docs/RUNBOOK-STRIPE-LIVE.md`;
  console.warn(meldezeile);
  const vermerk = `alarm_${ursache}`;
  if (sitzung.metadata[vermerk]) return;
  if (!(await alarm({ schluessel: `kauf-ohne-konto:${kunde}:${ursache}`, meldezeile }))) return;
  try {
    await billing.setCheckoutSessionMetadata(sitzung.id, { [vermerk]: "1" });
  } catch (error) {
    console.warn(`[kauf-konto] Alarm nicht an der Sitzung vermerkt kunde=${kunde}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function bezahlterKauf({ store, billing }: Abhaengigkeiten, kunde: string): Promise<BezahlterKauf | null> {
  const gelesenAm = await store.stripeAbgleich.uhr();
  const sitzungen = SITZUNGEN.parse(await billing.listCompletedCheckoutSessions(kunde));
  const sitzung = sitzungen.find(istBezahltOhneKonto);
  return sitzung ? { sitzung, gelesen: { abos: sitzungen.flatMap(({ subscription }) => subscription ?? []), gelesenAm } } : null;
}

function kaufAuswerten({ abrechnung, config }: Abhaengigkeiten, kunde: string, { sitzung, gelesen }: BezahlterKauf): Kauf | null {
  const zustand = abrechnung.kundenzustandAus(gelesen.abos, { tarifZuPreis: abrechnung.tarifZuPreis(config), kennungInKopie: null });
  const abo = aboNachKauf(zustand.ergebnis);
  if (abo === "beendet") return null;
  if (abo === "unklar") throw new AboUnklar(`Kauf noch nicht eindeutig kunde=${kunde} abo=${zustand.ergebnis}`);
  if (!hatZustimmung(sitzung.metadata)) {
    console.warn(`[kauf-konto] bezahlt ohne festgehaltene Zustimmung kunde=${kunde} abo=${aboKennung(sitzung)}`);
  }
  const { email, ...namen } = KAEUFER.parse(sitzung).customer_details;
  return {
    kunde,
    sitzung,
    sprache: zustand.sprache,
    email: normalizeEmail(email),
    ...nameAus(namen),
  };
}

interface EmailSuche {
  accounts: Pick<Abhaengigkeiten["accounts"], "mandantZurEmail">;
  workos: Pick<Abhaengigkeiten["workos"], "usersByEmail">;
}

async function kontenZurEmail({ accounts, workos }: EmailSuche, email: string) {
  const treffer = await workos.usersByEmail(email);
  const mandant = await accounts.mandantZurEmail(email);
  return { treffer, mandant, vorhanden: treffer.length > 0 || mandant !== null };
}

export function makeEmailHatKonto(deps: EmailSuche) {
  return async function emailHatKonto(email: string): Promise<boolean> {
    return (await kontenZurEmail(deps, email)).vorhanden;
  };
}

type Hindernis = (typeof EMAIL_HINDERNIS)[keyof typeof EMAIL_HINDERNIS] | null;

interface Berichtigung {
  accounts: {
    emailBerichtigen: (
      angaben: { sub: string; email: string },
      beimAnbieter: (konto: { tenantId: string; mandantZurEmail: Abhaengigkeiten["accounts"]["mandantZurEmail"] }) => Promise<Hindernis>,
    ) => Promise<{ hindernis: Hindernis }>;
  };
  workos: Pick<Abhaengigkeiten["workos"], "usersByEmail"> & { updateUserEmail: (sub: string, email: string) => Promise<Hindernis> };
  billing: { updateCustomerEmail: (kunde: string, email: string) => Promise<void> };
  store: SperreStore;
  abrechnung: Pick<Abhaengigkeiten["abrechnung"], "nacheinanderJeSchluessel">;
}

interface EmailAuftrag {
  sub: string;
  tenantId: string;
  email: string;
  stripeKunde: string | null;
}

export function makeEmailBerichtigen({ accounts, workos, billing, store, abrechnung }: Berichtigung) {
  async function ueberallAendern({ sub, email, stripeKunde }: EmailAuftrag): Promise<Hindernis> {
    const { hindernis } = await accounts.emailBerichtigen({ sub, email }, async ({ tenantId, mandantZurEmail }) => {
      const { treffer, mandant } = await kontenZurEmail({ accounts: { mandantZurEmail }, workos }, email);
      const fremd = treffer.some((nutzer) => nutzer.id !== sub) || (mandant !== null && mandant !== tenantId);
      return fremd ? EMAIL_HINDERNIS.VERGEBEN : workos.updateUserEmail(sub, email);
    });
    if (!hindernis && stripeKunde) await billing.updateCustomerEmail(stripeKunde, email);
    return hindernis;
  }

  return function emailBerichtigen(auftrag: EmailAuftrag): Promise<Hindernis> {
    return abrechnung.nacheinanderJeSchluessel(store, `konto-email:${auftrag.tenantId}`, () => ueberallAendern(auftrag));
  };
}

async function nutzerSuchen(deps: Abhaengigkeiten, { kunde, email }: Kauf) {
  const { store, workos } = deps;
  const eigener = await workos.userByExternalId(kunde);
  if (eigener) return { nutzer: eigener };
  const { treffer, mandant, vorhanden } = await kontenZurEmail(deps, email);
  const gekauft = await store.findTenantByCustomer(kunde);
  if (gekauft) return { mandant: gekauft.id };
  const inzwischenAngelegt = treffer.find((nutzer) => nutzer.external_id === kunde);
  if (inzwischenAngelegt) return { nutzer: inzwischenAngelegt };
  return vorhanden ? { vergebenAn: mandant } : null;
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

async function kontoEintragen(deps: Abhaengigkeiten, kauf: Kauf): Promise<NonNullable<KaufErgebnis>> {
  const wer = await nutzerBestimmen(deps, kauf);
  if ("mandant" in wer) return { id: wer.mandant };
  const { kunde, sitzung, email, sprache, firstName, lastName } = kauf;
  const vergeben = (mandant: string | null | undefined) =>
    kaufAlarmieren(deps, sitzung, { ursache: URSACHE.VERGEBEN, kunde, mandant }).then(() => FREMDES_KONTO);
  if ("vergebenAn" in wer) return vergeben(wer.vergebenAn);
  const sub = wer.nutzer.id;
  const konto = await deps.accounts.kontoAusKauf({ sub, email, stripeKunde: kunde, sprache });
  if (!konto) return vergeben((await deps.accounts.resolve(sub))?.tenantId ?? (await deps.accounts.mandantZurEmail(email)));
  await deps.applyTenantIdentity(konto.tenantId, { firstName, lastName });
  return { id: konto.tenantId };
}

async function kaufErfuellen(deps: Abhaengigkeiten, kunde: string): Promise<KaufErgebnis> {
  const bezahlt = await bezahlterKauf(deps, kunde);
  if (!bezahlt) return null;
  try {
    const kauf = kaufAuswerten(deps, kunde, bezahlt);
    if (!kauf) return null;
    const konto = await kontoEintragen(deps, kauf);
    return konto.id ? { ...konto, gelesen: bezahlt.gelesen } : konto;
  } catch (error) {
    const ursache = error instanceof AboUnklar ? URSACHE.ABO_UNKLAR : URSACHE.GESCHEITERT;
    if (!(await deps.store.findTenantByCustomer(kunde))) await kaufAlarmieren(deps, bezahlt.sitzung, { ursache, kunde });
    throw error;
  }
}

export function makeKaufKonto(deps: Abhaengigkeiten) {
  return async function mandantFuerStripeKunde(kunde: string): Promise<KaufErgebnis> {
    const bekannt = await deps.store.findTenantByCustomer(kunde);
    if (bekannt) return bekannt;
    return deps.abrechnung.nacheinanderJeSchluessel(deps.store, `kauf:${kunde}`, async () => {
      const inzwischen = await deps.store.findTenantByCustomer(kunde);
      return inzwischen ?? kaufErfuellen(deps, kunde);
    });
  };
}
