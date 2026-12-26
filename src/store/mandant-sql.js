import { inTransaktion } from "./kunde-sql.ts";
import {
  tenantSubscription,
  tenantStripe,
  tenantAboZustand,
  kycReached,
  tenantActiveSubscriber,
  tenantInactive,
  tenantSuspendedAt,
} from "./zustand/mandant.ts";

export const SPALTE_JE_SCHLUESSEL = Object.freeze({
  idpSubject: "idp_subject",
  kycLevel: "kyc_level",
  suspendedAt: "suspended_at",
  stripeCustomerId: "stripe_customer_id",
  stripePaymentMethodId: "stripe_payment_method_id",
  stripePaymentMethodType: "stripe_payment_method_type",
  stripeSubscriptionId: "stripe_subscription_id",
  stripePlanSlug: "stripe_plan_slug",
  stripeCurrentPeriodEnd: "stripe_current_period_end",
  stripeCurrentPeriodStart: "stripe_current_period_start",
  stripeCancelAtPeriodEnd: "stripe_cancel_at_period_end",
  stripeAboZustand: "abo_zustand",
  stripeEndetAm: "stripe_endet_am",
  numberProvisionSkipReason: "number_provision_skip_reason",
  numberProvisionSkipAt: "number_provision_skip_at",
  numberReleasePending: "number_release_pending",
});

export const ABO_SPALTEN = Object.freeze(["status", ...Object.values(SPALTE_JE_SCHLUESSEL)]);
const SPERRE_SPALTEN = ABO_SPALTEN.join(", ");
const LESEN_SQL = `SELECT ${SPERRE_SPALTEN} FROM tenant WHERE id = $1`;
const ERSTER_WERT_PLATZHALTER = 2;

function zeileZuSperre(zeile) {
  return {
    status: zeile.status,
    kycLevel: zeile.kyc_level,
    suspendedAt: zeile.suspended_at,
    stripeAboZustand: zeile.abo_zustand,
  };
}

function sperreAusZustand(zustand, tenantId) {
  return {
    kycReached: (minLevel) => kycReached(zustand, tenantId, minLevel),
    inactive: () => tenantInactive(zustand, tenantId),
    activeSubscriber: (minLevel) => tenantActiveSubscriber(zustand, tenantId, minLevel),
    aboZustand: () => tenantAboZustand(zustand, tenantId),
    suspendedAt: () => tenantSuspendedAt(zustand, tenantId),
  };
}

const ALS_ZAHL = new Set(["stripeCurrentPeriodEnd", "stripeCurrentPeriodStart", "stripeEndetAm"]);

export function aboAusZeile(zeile) {
  const felder = { status: zeile.status };
  for (const [schluessel, spalte] of Object.entries(SPALTE_JE_SCHLUESSEL)) {
    const wert = zeile[spalte] ?? null;
    felder[schluessel] = wert !== null && ALS_ZAHL.has(schluessel) ? Number(wert) : wert;
  }
  return felder;
}

export function aboLesungAus(tenantId, zeile) {
  const felder = Object.fromEntries(
    Object.entries(zeile ? aboAusZeile(zeile) : {}).filter(([, wert]) => wert !== null),
  );
  const zustand = { tenants: [{ id: tenantId, ...felder }] };
  return {
    abo: tenantSubscription(zustand, tenantId),
    stripe: tenantStripe(zustand, tenantId),
    felder,
  };
}

const schreiberFuer = (spalten) => async (client, tenantId, werte) => {
  const schluessel = Object.keys(werte);
  const setzen = schluessel.map(
    (key, index) => `${spalten[key]} = $${index + ERSTER_WERT_PLATZHALTER}`,
  );
  const { rows } = await client.query(
    `UPDATE tenant SET ${setzen.join(", ")} WHERE id = $1 RETURNING ${SPERRE_SPALTEN}`,
    [tenantId, ...schluessel.map((key) => werte[key])],
  );
  if (rows.length === 0) throw new Error("Mandant nicht in der Datenbank");
  return rows[0];
};

const sperreSchreiben = schreiberFuer(SPALTE_JE_SCHLUESSEL);

const sperreZeile = async (client, tenantId) =>
  (await client.query(LESEN_SQL, [tenantId])).rows[0] ?? null;

export async function kaufBestaetigen(client, tenantId) {
  const { rows } = await client.query(
    "UPDATE account SET kauf_unbestaetigt = false WHERE tenant_id = $1 AND kauf_unbestaetigt RETURNING sub",
    [tenantId],
  );
  if (rows.length === 0) return;
  await client.query("UPDATE session SET invalidated_at = now() WHERE tenant_id = $1 AND invalidated_at IS NULL", [tenantId]);
}

const unbestaetigtSql = (mandant) =>
  `EXISTS (SELECT 1 FROM account k WHERE k.tenant_id = ${mandant} AND k.kauf_unbestaetigt) AS unbestaetigt`;

function macheAboSql({ runner, schreiber }) {
  const aboLesen = async (tenantId) =>
    aboLesungAus(tenantId, await runner.withClient((client) => sperreZeile(client, tenantId)));

  async function mandantenSperren() {
    const { rows } = await runner.withClient((client) =>
      client.query(`SELECT id, ${SPERRE_SPALTEN} FROM tenant`),
    );
    return rows.map((zeile) => ({ id: zeile.id, ...aboAusZeile(zeile) }));
  }

  async function mandantenMitVermerk(schluessel) {
    const spalte = SPALTE_JE_SCHLUESSEL[schluessel];
    const { rows } = await runner.withClient((client) =>
      client.query(`SELECT id FROM tenant WHERE ${spalte} = true`),
    );
    return rows.map((zeile) => ({ id: zeile.id }));
  }

  async function mandantZuStripeKunde(customerId) {
    const { rows } = await runner.withClient((client) =>
      client.query("SELECT id FROM tenant WHERE stripe_customer_id = $1 LIMIT 2", [customerId]),
    );
    if (rows.length > 1) throw new Error("[stripe-webhook] Kundennummer mehrfach in der Datenbank");
    return rows[0] ? { id: rows[0].id } : null;
  }

  async function mandantZuAnmeldung(sub, { geprueft = false } = {}) {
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
    if (!rows[0]) return null;
    const { tenant_id: tenantId, unbestaetigt } = rows[0];
    if (geprueft && unbestaetigt) {
      await schreiber.withClient((client) => inTransaktion(client, tenantId, () => kaufBestaetigen(client, tenantId)));
    }
    return tenantId;
  }

  async function direktSchreiben(tenantId, werte) {
    if (Object.keys(werte).length === 0) return null;
    return schreiber.withClient((client) =>
      inTransaktion(client, tenantId, () => sperreSchreiben(client, tenantId, werte)),
    );
  }

  async function stripeKundeSetzenFallsLeer(tenantId, customerId) {
    return schreiber.withClient((client) =>
      inTransaktion(client, tenantId, async () => {
        const gesetzt = await client.query(
          `UPDATE tenant SET stripe_customer_id = $2 WHERE id = $1 AND stripe_customer_id IS NULL RETURNING ${SPERRE_SPALTEN}`,
          [tenantId, customerId],
        );
        const zeile = gesetzt.rows[0] ?? (await sperreZeile(client, tenantId));
        if (!zeile) throw new Error("Mandant nicht in der Datenbank");
        return aboAusZeile(zeile);
      }),
    );
  }

  async function sperreSetzen(tenantId, sql, werte) {
    return schreiber.withClient((client) =>
      inTransaktion(client, tenantId, async () => {
        const { rows } = await client.query(sql, [tenantId, ...werte]);
        return rows[0] ?? null;
      }),
    );
  }

  const suspendierungSetzenFallsLeer = (tenantId, jetztIso) =>
    sperreSetzen(
      tenantId,
      `UPDATE tenant SET suspended_at = COALESCE(suspended_at, $2) WHERE id = $1 RETURNING ${SPERRE_SPALTEN}`,
      [jetztIso],
    );

  const suspendierungAufheben = (tenantId) =>
    sperreSetzen(tenantId, `UPDATE tenant SET suspended_at = NULL WHERE id = $1 RETURNING ${SPERRE_SPALTEN}`, []);

  return {
    aboLesen,
    mandantenSperren,
    mandantenMitVermerk,
    mandantZuStripeKunde,
    mandantZuAnmeldung,
    direktSchreiben,
    stripeKundeSetzenFallsLeer,
    suspendierungSetzenFallsLeer,
    suspendierungAufheben,
  };
}

export function macheMandantSql({ runner, schreiber = runner }) {
  async function sperreLesen(tenantId) {
    const zeile = await runner.withClient((client) => sperreZeile(client, tenantId));
    const felder = zeileZuSperre(zeile ?? {});
    return { ...sperreAusZustand({ tenants: [{ id: tenantId, ...felder }] }, tenantId), felder: zeile ? felder : null };
  }

  return {
    sperreLesen,
    ...macheAboSql({ runner, schreiber }),
  };
}
