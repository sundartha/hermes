import { z } from "zod";
import { EMAIL_HINDERNIS, tenantIdForSubject, TENANT_STATUS, type Standort } from "../begriffe/eingang.ts";
import {
  anmeldungHinterlegen,
  kaufBestaetigen,
  kontoAnlegen,
  kontoEmailSetzen,
  kontoEntfernen,
  kontoRolleSetzen,
  kundenstatusSetzen,
  kundeZurAnmeldungAnlegen,
  stripeKundeEintragen,
  type Laeufer,
  type Verbindung,
} from "../kundendaten/eingang.ts";
import { inEigenerTransaktion } from "../store/eingang.js";
import { normalizeEmail } from "../utils/eingang.ts";
import { resolveOnboardCountry, tenantGeoForCountry } from "./geo/resolve.ts";
import { sitzungEintragen, sitzungenBeenden } from "./sitzungen-ablage.ts";

const GRUND = "Der Kunde entsteht erst in dieser Transaktion, eine Ablehnung nimmt ihn zurück";

const OFFENER_MANDANT_SQL = `SELECT a.tenant_id FROM account a JOIN tenant t ON t.id = a.tenant_id
     WHERE a.email = $1 AND t.status <> $2 ORDER BY a.created_at ASC LIMIT 1`;
const EMAIL_SPERREN_SQL = "SELECT pg_advisory_xact_lock(hashtext($1))";
const KONTO_SQL = `SELECT a.sub, a.email, a.role, a.tenant_id AS "tenantId", a.kauf_unbestaetigt AS "kaufUnbestaetigt", t.status
     FROM account a JOIN tenant t ON t.id = a.tenant_id WHERE a.sub = $1`;
const KONTO_SPERREN_SQL = `${KONTO_SQL} FOR UPDATE OF a`;
const KAUFKONTO_SPERREN_SQL =
  "SELECT sub FROM account WHERE tenant_id = $1 AND kauf_unbestaetigt ORDER BY created_at, sub LIMIT 1 FOR UPDATE";
const KONTEN_DES_MANDANTEN_SQL = "SELECT sub, email FROM account WHERE tenant_id = $1 ORDER BY created_at DESC, sub ASC";
const ABGLEICH_SQL = `SELECT t.id AS "tenantId", t.idp_subject AS "idpSubject",
                  a.sub, a.email, a.created_at AS "createdAt"
             FROM tenant t JOIN account a ON a.tenant_id = t.id
            WHERE t.id IN (SELECT tenant_id FROM account GROUP BY tenant_id HAVING count(*) > 1)
               OR (t.idp_subject IS NOT NULL
                   AND t.idp_subject NOT IN (SELECT sub FROM account WHERE tenant_id = t.id))
            ORDER BY t.id, a.created_at`;
const MANDANTEN_SQL = `SELECT id, status, created_at AS "createdAt" FROM tenant ORDER BY created_at`;

const OFFENE_MANDANTEN = z.array(z.object({ tenant_id: z.string() }));
const KONTEN = z.array(
  z.object({
    sub: z.string(),
    email: z.string(),
    role: z.string(),
    tenantId: z.string(),
    kaufUnbestaetigt: z.boolean(),
    status: z.string(),
  }),
);
const KAUFKONTEN = z.array(z.object({ sub: z.string() }));
export const ADRESSEN = z.array(z.object({ sub: z.string(), email: z.string() }));
const ABGLEICH = z.array(
  z.object({
    tenantId: z.string(),
    idpSubject: z.string().nullable(),
    sub: z.string(),
    email: z.string(),
    createdAt: z.date(),
  }),
);
const MANDANTEN = z.array(z.object({ id: z.string(), status: z.string(), createdAt: z.date() }));

type Konto = z.infer<typeof KONTEN>[number];
type Adresse = z.infer<typeof ADRESSEN>[number];
type MandantZurEmail = (email: string) => Promise<string | null>;
export type EmailHindernis = (typeof EMAIL_HINDERNIS)[keyof typeof EMAIL_HINDERNIS] | null;
type BeimAnbieter = (konto: { tenantId: string; mandantZurEmail: MandantZurEmail }) => Promise<EmailHindernis>;

interface Anmeldung {
  sub: string;
  email: string | null;
  sprache?: string | undefined;
}

interface Kauf {
  sub: string;
  email: string;
  stripeKunde: string;
  sprache: string;
}

interface KaufSitzung {
  tenantId: string;
  ttlSeconds: number;
}

interface Anlage {
  geo: Standort;
  willkommenVormerken?: ((client: Verbindung, kunde: { tenantId: string; sprache: string | undefined }) => Promise<unknown>) | undefined;
}

interface Einstellungen extends Pick<Anlage, "willkommenVormerken"> {
  defaultCountry?: string | undefined;
}

export interface Kontenablage {
  upsertOnFirstLogin: (anmeldung: Anmeldung) => Promise<Pick<Konto, "tenantId" | "status" | "role">>;
  kontoAusKauf: (kauf: Kauf) => Promise<{ tenantId: string } | null>;
  sitzungAusKauf: (angaben: KaufSitzung) => Promise<{ id: string } | null>;
  emailBerichtigen: (angaben: Adresse, beimAnbieter: BeimAnbieter) => Promise<{ hindernis: EmailHindernis }>;
  mandantZurEmail: MandantZurEmail;
  resolve: (sub: string) => Promise<Konto | null>;
  accountByTenant: (tenantId: string) => Promise<Adresse | null>;
  hatKonto: (tenantId: string) => Promise<boolean>;
  accountsForOrphanReconcile: () => Promise<z.infer<typeof ABGLEICH>>;
  dropAccount: (sub: string) => Promise<boolean>;
  setIdpSubject: (tenantId: string, sub: string) => Promise<boolean>;
  setStatus: (tenantId: string, status: string) => Promise<boolean>;
  listTenants: () => Promise<z.infer<typeof MANDANTEN>>;
  setRole: (email: string, role: string) => Promise<boolean>;
}

async function offenerMandantZurEmail(client: Verbindung, email: string): Promise<string | null> {
  const { rows } = await client.query(OFFENER_MANDANT_SQL, [email, TENANT_STATUS.CLOSED]);
  return OFFENE_MANDANTEN.parse(rows)[0]?.tenant_id ?? null;
}

async function emailSperren(client: Verbindung, email: string): Promise<void> {
  await client.query(EMAIL_SPERREN_SQL, [email]);
}

async function mandantFindenOderAnlegen(
  client: Verbindung,
  { sub, email, geo }: Adresse & Pick<Anlage, "geo">,
): Promise<{ tenantId: string; neu: boolean }> {
  await emailSperren(client, email);
  const vorhanden = await offenerMandantZurEmail(client, email);
  if (vorhanden) return { tenantId: vorhanden, neu: false };
  const tenantId = tenantIdForSubject(sub);
  const { neu } = await kundeZurAnmeldungAnlegen(client, { tenantId, sub, standort: geo });
  return { tenantId, neu };
}

async function kontoLesen(client: Verbindung, sub: string, { sperren = false } = {}): Promise<Konto | null> {
  const { rows } = await client.query(sperren ? KONTO_SPERREN_SQL : KONTO_SQL, [sub]);
  return KONTEN.parse(rows)[0] ?? null;
}

export async function kaufBestaetigenUndSitzungenBeenden(client: Verbindung, tenantId: string): Promise<void> {
  if (await kaufBestaetigen(client, tenantId)) await sitzungenBeenden(client, tenantId);
}

async function anmeldungSchreiben(
  client: Verbindung,
  { sub, email, sprache }: Adresse & Pick<Anmeldung, "sprache">,
  { geo, willkommenVormerken }: Anlage,
): Promise<Pick<Konto, "tenantId" | "status" | "role">> {
  const { tenantId, neu } = await mandantFindenOderAnlegen(client, { sub, email, geo });
  await kontoAnlegen(client, { sub, tenantId, email });
  const konto = await kontoLesen(client, sub);
  if (!konto) throw new Error("Das eben angelegte Konto fehlt");
  await kaufBestaetigenUndSitzungenBeenden(client, konto.tenantId);
  if (neu && konto.tenantId === tenantId) await willkommenVormerken?.(client, { tenantId, sprache });
  return { tenantId: konto.tenantId, status: konto.status, role: konto.role };
}

async function kontoAusKaufSchreiben(
  client: Verbindung,
  { sub, email, stripeKunde, sprache }: Kauf,
  { geo, willkommenVormerken }: Anlage,
): Promise<{ tenantId: string } | null> {
  const { tenantId, neu } = await mandantFindenOderAnlegen(client, { sub, email, geo });
  if (neu) await kontoAnlegen(client, { sub, tenantId, email, kaufUnbestaetigt: true });
  const konto = await kontoLesen(client, sub);
  if (konto?.tenantId !== tenantId) return null;
  if (!(await stripeKundeEintragen(client, { tenantId, stripeKunde }))) return null;
  if (neu) await willkommenVormerken?.(client, { tenantId, sprache });
  return { tenantId };
}

async function sitzungAusKaufSchreiben(client: Verbindung, { tenantId, ttlSeconds }: KaufSitzung): Promise<{ id: string } | null> {
  const { rows } = await client.query(KAUFKONTO_SPERREN_SQL, [tenantId]);
  const [konto] = KAUFKONTEN.parse(rows);
  return konto ? sitzungEintragen(client, { sub: konto.sub, tenantId, ttlSeconds }) : null;
}

async function emailBerichtigenSchreiben(
  client: Verbindung,
  { sub, email }: Adresse,
  beimAnbieter: BeimAnbieter,
): Promise<{ hindernis: EmailHindernis }> {
  await emailSperren(client, email);
  const konto = await kontoLesen(client, sub, { sperren: true });
  if (!konto?.kaufUnbestaetigt) return { hindernis: EMAIL_HINDERNIS.BESTAETIGT };
  const mandantZurEmail: MandantZurEmail = (gesucht) => offenerMandantZurEmail(client, gesucht);
  const hindernis = await beimAnbieter({ tenantId: konto.tenantId, mandantZurEmail });
  if (!hindernis) await kontoEmailSetzen(client, { sub, email });
  return { hindernis };
}

async function kontenDesMandanten(client: Verbindung, tenantId: string): Promise<Adresse[]> {
  return ADRESSEN.parse((await client.query(KONTEN_DES_MANDANTEN_SQL, [tenantId])).rows);
}

export function newestAccountIfUnanimousEmail(konten: readonly Adresse[]): Adresse | null {
  const [newest] = konten;
  if (!newest) return null;
  const email = normalizeEmail(newest.email);
  if (!konten.every((konto) => normalizeEmail(konto.email) === email)) return null;
  return { sub: newest.sub, email: newest.email };
}

export function makeAccounts(runner: Laeufer, { defaultCountry = "", willkommenVormerken }: Einstellungen = {}): Kontenablage {
  const anlage: Anlage = {
    geo: tenantGeoForCountry(resolveOnboardCountry({ fallbackCountry: defaultCountry })),
    willkommenVormerken,
  };
  const transaktion = <Ergebnis>(arbeit: (client: Verbindung) => Promise<Ergebnis>): Promise<Ergebnis> =>
    runner.withClient((client) =>
      inEigenerTransaktion(client, { grund: GRUND, speichern: (ergebnis: Ergebnis) => ergebnis !== null }, () => arbeit(client)),
    );
  return {
    async upsertOnFirstLogin({ sub, email, sprache }) {
      const normalizedEmail = normalizeEmail(email);
      if (!normalizedEmail) {
        console.warn("[web-auth] Login abgelehnt: Email nicht verifiziert");
        throw new Error("login rejected: verified email required");
      }
      return transaktion((client) => anmeldungSchreiben(client, { sub, email: normalizedEmail, sprache }, anlage));
    },
    kontoAusKauf: (kauf) => transaktion((client) => kontoAusKaufSchreiben(client, kauf, anlage)),
    sitzungAusKauf: (angaben) => transaktion((client) => sitzungAusKaufSchreiben(client, angaben)),
    emailBerichtigen: (angaben, beimAnbieter) =>
      transaktion((client) => emailBerichtigenSchreiben(client, angaben, beimAnbieter)),
    mandantZurEmail: (email) => runner.withClient((client) => offenerMandantZurEmail(client, email)),
    resolve: (sub) => runner.withClient((client) => kontoLesen(client, sub)),
    async accountByTenant(tenantId) {
      return newestAccountIfUnanimousEmail(await runner.withClient((client) => kontenDesMandanten(client, tenantId)));
    },
    async hatKonto(tenantId) {
      return (await runner.withClient((client) => kontenDesMandanten(client, tenantId))).length > 0;
    },
    async accountsForOrphanReconcile() {
      return ABGLEICH.parse((await runner.withClient((client) => client.query(ABGLEICH_SQL))).rows);
    },
    dropAccount: (sub) => runner.withClient((client) => kontoEntfernen(client, sub)),
    setIdpSubject: (tenantId, sub) => runner.withClient((client) => anmeldungHinterlegen(client, { tenantId, sub })),
    setStatus: (tenantId, status) => runner.withClient((client) => kundenstatusSetzen(client, { tenantId, status })),
    async listTenants() {
      return MANDANTEN.parse((await runner.withClient((client) => client.query(MANDANTEN_SQL))).rows);
    },
    setRole: (email, role) => runner.withClient((client) => kontoRolleSetzen(client, { email, role })),
  };
}
