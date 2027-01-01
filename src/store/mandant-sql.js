import { z } from "zod";

import {
  isKnownPlanSlug,
  kycReached,
  KUNDENZUSTAND,
  KYC_ORDER,
  SUBSCRIPTION_PATCH_FIELDS,
  TENANT_STATUS,
  tenantActiveSubscriber,
  tenantInactive,
} from "../begriffe/eingang.ts";
import { imMandantenArbeit } from "../db/im-mandanten-arbeit.ts";
import { jetztDatum } from "../utils/eingang.ts";

const SPALTE_JE_SCHLUESSEL = Object.freeze({
  idpSubject: "idp_subject",
  kycLevel: "kyc_level",
  suspendedAt: "suspended_at",
  stripeCustomerId: "stripe_customer_id",
  stripePaymentMethodId: "stripe_payment_method_id",
  stripePaymentMethodType: "stripe_payment_method_type",
  stripeSubscriptionId: "stripe_subscription_id",
  stripePlanSlug: "stripe_plan_slug",
  stripePreisKennung: "stripe_price_id",
  stripeCurrentPeriodEnd: "stripe_current_period_end",
  stripeCurrentPeriodStart: "stripe_current_period_start",
  stripeCancelAtPeriodEnd: "stripe_cancel_at_period_end",
  stripeAboZustand: "abo_zustand",
  stripeEndetAm: "stripe_endet_am",
  numberReleasePending: "number_release_pending",
});

const TEXT = z.string().nullable();
const ZAHL = z.coerce.number().nullable();
const JA_NEIN = z.boolean().nullable();
const ABODATEN = z.object({
  status: z.string(),
  idpSubject: TEXT,
  kycLevel: TEXT.transform((wert) => KYC_ORDER.find((stufe) => stufe === wert) ?? null),
  suspendedAt: TEXT,
  stripeCustomerId: TEXT,
  stripePaymentMethodId: TEXT,
  stripePaymentMethodType: TEXT,
  stripeSubscriptionId: TEXT,
  stripePlanSlug: TEXT,
  stripePreisKennung: TEXT,
  stripeCurrentPeriodEnd: ZAHL,
  stripeCurrentPeriodStart: ZAHL,
  stripeCancelAtPeriodEnd: JA_NEIN,
  stripeAboZustand: TEXT,
  stripeEndetAm: ZAHL,
  numberReleasePending: JA_NEIN,
});
const ABODATEN_FELDER = ABODATEN.keyof().options;
const ZEILEN = z.array(z.record(z.unknown()));
const KENNUNGEN = z.array(z.object({ id: z.string() }));
const KUNDENZEILEN = z.array(z.object({ id: z.string() }).passthrough());
const ZUORDNUNGEN = z.array(z.object({ tenant_id: z.string(), unbestaetigt: z.boolean() }));

export const ABO_SPALTEN = Object.freeze(["status", ...Object.values(SPALTE_JE_SCHLUESSEL)]);
const SPALTEN_LISTE = ABO_SPALTEN.join(", ");
const LESEN_SQL = `SELECT ${SPALTEN_LISTE} FROM tenant WHERE id = $1`;
const ALLE_LESEN_SQL = `SELECT id, ${SPALTEN_LISTE} FROM tenant WHERE $1::text[] IS NULL OR id = ANY($1)`;
const SPERREN_SQL = "UPDATE tenant SET suspended_at = COALESCE(suspended_at, $2) WHERE id = $1";
const ENTSPERREN_SQL = "UPDATE tenant SET suspended_at = NULL WHERE id = $1";
const ERSTER_WERT_PLATZHALTER = 2;

const STRIPE_SCHLUESSEL = Object.freeze({
  customerId: "stripeCustomerId",
  paymentMethodId: "stripePaymentMethodId",
  paymentMethodType: "stripePaymentMethodType",
});

const unbestaetigtSql = (mandant) =>
  `EXISTS (SELECT 1 FROM account k WHERE k.tenant_id = ${mandant} AND k.kauf_unbestaetigt) AS unbestaetigt`;

function aboAusZeile(zeile) {
  const werte = Object.entries(SPALTE_JE_SCHLUESSEL).map(([schluessel, spalte]) => [schluessel, zeile[spalte] ?? null]);
  return ABODATEN.parse({ status: zeile["status"], ...Object.fromEntries(werte) });
}

function ohneLeere(kunde) {
  const felder = { ...kunde };
  for (const feld of ABODATEN_FELDER) if (felder[feld] === null) Reflect.deleteProperty(felder, feld);
  return felder;
}

const OHNE_ABO = aboAusZeile({ status: "" });

export function aboLesungAus(zeile) {
  const gelesen = zeile?.["status"] == null ? null : aboAusZeile(zeile);
  const kunde = gelesen ?? OHNE_ABO;
  return {
    abo: {
      subscriptionId: kunde.stripeSubscriptionId,
      planSlug: kunde.stripePlanSlug,
      preisKennung: kunde.stripePreisKennung,
      currentPeriodEnd: kunde.stripeCurrentPeriodEnd,
      currentPeriodStart: kunde.stripeCurrentPeriodStart,
      cancelAtPeriodEnd: kunde.stripeCancelAtPeriodEnd ?? false,
      zustand: kunde.stripeAboZustand,
      endetAm: kunde.stripeEndetAm,
    },
    stripe: {
      customerId: kunde.stripeCustomerId,
      paymentMethodId: kunde.stripePaymentMethodId,
      paymentMethodType: kunde.stripePaymentMethodType,
    },
    felder: ohneLeere(gelesen),
  };
}

function sperreAus(gelesen) {
  const kunde = gelesen ?? {};
  return {
    kycReached: (minLevel) => kycReached(kunde, minLevel),
    inactive: () => tenantInactive(kunde),
    activeSubscriber: (minLevel) => tenantActiveSubscriber(kunde, minLevel),
    aboZustand: () => kunde.stripeAboZustand ?? null,
    suspendedAt: () => kunde.suspendedAt ?? null,
    felder: gelesen,
  };
}

function macheLeser(runner) {
  const lesen = async (sql, werte) => (await runner.withClient((client) => client.query(sql, werte))).rows;

  const zeileLesen = (tenantId) =>
    runner.withClient((client) =>
      imMandantenArbeit(client, { tenantId }, async () => ZEILEN.parse((await client.query(LESEN_SQL, [tenantId])).rows)[0]),
    );

  async function mandantSperreGelesen(tenantId) {
    const zeile = await zeileLesen(tenantId);
    return sperreAus(zeile ? aboAusZeile(zeile) : null);
  }

  const aboGelesen = async (tenantId) => aboLesungAus(await zeileLesen(tenantId));

  const mandantenSperren = async ({ ids = null } = {}) =>
    KUNDENZEILEN.parse(await lesen(ALLE_LESEN_SQL, [ids])).map((zeile) => ({ id: zeile.id, ...aboAusZeile(zeile) }));

  return {
    mandantSperreGelesen,
    kycReached: async (tenantId, minLevel) => (await mandantSperreGelesen(tenantId)).kycReached(minLevel),
    tenantActiveSubscriber: async (tenantId, minLevel) => (await mandantSperreGelesen(tenantId)).activeSubscriber(minLevel),
    tenantInactive: async (tenantId) => (await mandantSperreGelesen(tenantId)).inactive(),
    tenantSuspendedAt: async (tenantId) => (await mandantSperreGelesen(tenantId)).suspendedAt(),
    aboGelesen,
    tenantSubscription: async (tenantId) => (await aboGelesen(tenantId)).abo,
    contractEndCleanupPending: async (tenantId) => ({
      numberReleasePending: (await aboGelesen(tenantId)).felder.numberReleasePending ?? false,
    }),
    mandantenSperren,
    async bestandsKundennummern() {
      const offen = (await mandantenSperren()).filter(
        ({ status, stripeAboZustand }) =>
          status === TENANT_STATUS.ACTIVE && (!stripeAboZustand || stripeAboZustand === KUNDENZUSTAND.ZAHLUNG_OFFEN),
      );
      return [...new Set(offen.flatMap(({ stripeCustomerId }) => (stripeCustomerId ? [stripeCustomerId] : [])))];
    },
    tenantsPendingContractEndCleanup: async () =>
      KENNUNGEN.parse(await lesen("SELECT id FROM tenant WHERE number_release_pending = true")),
    async findTenantByCustomer(customerId) {
      if (!customerId) return null;
      const kunden = KENNUNGEN.parse(await lesen("SELECT id FROM tenant WHERE stripe_customer_id = $1 LIMIT 2", [customerId]));
      if (kunden.length > 1) throw new Error("[stripe-webhook] Kundennummer mehrfach in der Datenbank");
      return kunden[0] ?? null;
    },
  };
}

async function mandantAendern(client, setzen, werte) {
  const { rows } = await client.query(`UPDATE tenant SET ${setzen} WHERE id = $1 RETURNING ${SPALTEN_LISTE}`, werte);
  const [zeile] = ZEILEN.parse(rows);
  if (!zeile) throw new Error("Mandant nicht in der Datenbank");
  return aboAusZeile(zeile);
}

function gesetzteSpalten(schluesselJeFeld, patch) {
  const werte = new Map(Object.entries(patch));
  return Object.entries(schluesselJeFeld)
    .filter(([feld]) => werte.get(feld) !== undefined)
    .map(([feld, schluessel]) => [SPALTE_JE_SCHLUESSEL[schluessel], werte.get(feld)]);
}

function macheSchreiber(schreiben) {
  const felderSchreiben =
    (schluesselJeFeld) =>
    async (tenantId, patch = {}) => {
      const spalten = gesetzteSpalten(schluesselJeFeld, patch);
      if (spalten.length === 0) return;
      const setzen = spalten.map(([spalte], index) => `${spalte} = $${String(index + ERSTER_WERT_PLATZHALTER)}`);
      await schreiben(tenantId, (client) => mandantAendern(client, setzen.join(", "), [tenantId, ...spalten.map(([, wert]) => wert)]));
    };
  const stufeSchreiben = felderSchreiben({ kycLevel: "kycLevel" });
  const aboSchreiben = felderSchreiben(SUBSCRIPTION_PATCH_FIELDS);

  return {
    async setKycLevel(tenantId, level) {
      if (!KYC_ORDER.some((stufe) => stufe === level)) throw new Error(`setKycLevel: unbekannte KYC-Stufe ${level}`);
      await stufeSchreiben(tenantId, { kycLevel: level });
    },
    async setSuspendedAtIfAbsent(tenantId) {
      await schreiben(tenantId, (client) => client.query(SPERREN_SQL, [tenantId, jetztDatum().toISOString()]));
    },
    async clearSuspendedAt(tenantId) {
      await schreiben(tenantId, (client) => client.query(ENTSPERREN_SQL, [tenantId]));
    },
    setTenantStripe: felderSchreiben(STRIPE_SCHLUESSEL),
    async setTenantSubscription(tenantId, patch) {
      const { planSlug } = patch;
      if (planSlug && !isKnownPlanSlug(planSlug)) {
        throw new Error(`setTenantSubscription: unbekannter Plan-Slug '${planSlug}' (kein Katalog-Eintrag)`);
      }
      await aboSchreiben(tenantId, patch);
    },
    setContractEndCleanupPending: felderSchreiben({ numberReleasePending: "numberReleasePending" }),
    async stripeKundeSetzenFallsLeer(tenantId, customerId) {
      const setzen = "stripe_customer_id = COALESCE(stripe_customer_id, $2)";
      return (await schreiben(tenantId, (client) => mandantAendern(client, setzen, [tenantId, customerId]))).stripeCustomerId;
    },
  };
}

export async function kaufBestaetigen(client, tenantId) {
  const { rows } = await client.query(
    "UPDATE account SET kauf_unbestaetigt = false WHERE tenant_id = $1 AND kauf_unbestaetigt RETURNING sub",
    [tenantId],
  );
  if (rows.length === 0) return;
  await client.query("UPDATE session SET invalidated_at = now() WHERE tenant_id = $1 AND invalidated_at IS NULL", [tenantId]);
}

function macheAnmeldung(runner, schreiben) {
  return {
    async mandantZuAnmeldung(sub, { geprueft = false } = {}) {
      const { rows } = await runner.withClient(async (client) => {
        const konto = await client.query(
          `SELECT a.tenant_id, ${unbestaetigtSql("a.tenant_id")} FROM account a WHERE a.sub = $1 LIMIT 1`,
          [sub],
        );
        if (konto.rows.length > 0) return konto;
        return client.query(
          `SELECT t.id AS tenant_id, ${unbestaetigtSql("t.id")} FROM tenant t WHERE t.idp_subject = $1 ORDER BY t.id LIMIT 1`,
          [sub],
        );
      });
      const [zuordnung] = ZUORDNUNGEN.parse(rows);
      if (!zuordnung) return null;
      const { tenant_id: tenantId, unbestaetigt } = zuordnung;
      if (geprueft && unbestaetigt) await schreiben(tenantId, (client) => kaufBestaetigen(client, tenantId));
      return tenantId;
    },
  };
}

export function macheMandantSql({ runner, schreiber = runner }) {
  const schreiben = (tenantId, arbeit) =>
    schreiber.withClient((client) => imMandantenArbeit(client, { tenantId }, arbeit));
  return { ...macheLeser(runner), ...macheSchreiber(schreiben), ...macheAnmeldung(runner, schreiben) };
}
