import { listenLesen } from "./newsletter-liste-sql.ts";
import { inTransaktion } from "./kunde-sql.ts";
import {
  findTenant,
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
  stripeNumberSetupFeeExempt: "stripe_number_setup_fee_exempt",
  stripeCancelAtPeriodEnd: "stripe_cancel_at_period_end",
  stripeAboZustand: "abo_zustand",
  stripeEndetAm: "stripe_endet_am",
  numberProvisionSkipReason: "number_provision_skip_reason",
  numberProvisionSkipAt: "number_provision_skip_at",
  numberReleasePending: "number_release_pending",
  cancellationMailPending: "cancellation_mail_pending",
  cancellationMailReceivedAt: "cancellation_mail_received_at",
  cancellationMailLanguage: "cancellation_mail_language",
});

const SPERRE_SPALTEN = ["status", ...Object.values(SPALTE_JE_SCHLUESSEL), "stand"].join(", ");
const LESEN_SQL = `SELECT ${SPERRE_SPALTEN} FROM tenant WHERE id = $1`;
const ERSTER_WERT_PLATZHALTER = 2;
const KEIN_STAND = -1;
const SCHREIBFEHLER = "[pg] mandant-sperre schreiben fehlgeschlagen:";
const NICHT_GESCHRIEBEN = "Mandanten-Sperre nicht in die Datenbank geschrieben";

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

const jsonWert = (wert) => (Array.isArray(wert) ? JSON.stringify(wert) : wert);

const schreiberFuer = (spalten) => async (client, tenantId, werte) => {
  const schluessel = Object.keys(werte);
  const setzen = schluessel.map(
    (key, index) => `${spalten[key]} = $${index + ERSTER_WERT_PLATZHALTER}`,
  );
  const { rows } = await client.query(
    `UPDATE tenant SET ${setzen.join(", ")} WHERE id = $1 RETURNING ${SPERRE_SPALTEN}`,
    [tenantId, ...schluessel.map((key) => jsonWert(werte[key]))],
  );
  if (rows.length === 0) throw new Error("Mandant nicht in der Datenbank");
  return rows[0];
};

export const sperreSchreiben = schreiberFuer(SPALTE_JE_SCHLUESSEL);

async function listeSchreiben(client, tenantId, { sql, werte }) {
  const { rows } = await client.query(sql, [tenantId, ...werte]);
  if (rows.length === 0) throw new Error("Mandant nicht in der Datenbank");
  return rows[0];
}

const sperreZeile = async (client, tenantId) =>
  (await client.query(LESEN_SQL, [tenantId])).rows[0] ?? null;

function macheAboSql({ runner, schreibenMitSpalten }) {
  async function aboLesen(tenantId) {
    const zeile = await runner.withClient((client) => sperreZeile(client, tenantId));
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

  async function mandantenSperren() {
    const { rows } = await runner.withClient((client) =>
      client.query(`SELECT id, ${SPERRE_SPALTEN} FROM tenant`),
    );
    return rows.map((zeile) => ({
      id: zeile.id,
      ...Object.fromEntries(Object.entries(aboAusZeile(zeile)).filter(([, wert]) => wert !== null)),
    }));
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

  async function mandantZuAnmeldung(sub) {
    if (!sub) return null;
    const { rows } = await runner.withClient(async (client) => {
      const konto = await client.query("SELECT tenant_id FROM account WHERE sub = $1 LIMIT 1", [sub]);
      if (konto.rows.length > 0) return konto;
      return client.query("SELECT id AS tenant_id FROM tenant WHERE idp_subject = $1 ORDER BY id LIMIT 1", [sub]);
    });
    return rows[0]?.tenant_id ?? null;
  }

  async function direktSchreiben(tenantId, werte) {
    if (Object.keys(werte).length === 0) return null;
    return runner.withClient((client) =>
      inTransaktion(client, tenantId, () => schreibenMitSpalten(client, tenantId, werte)),
    );
  }

  async function stripeKundeSetzenFallsLeer(tenantId, customerId) {
    return runner.withClient((client) =>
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
    return runner.withClient((client) =>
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

export function macheMandantSql({ einreihen, runner, requireState, stammdatenSpalten,protokoll = console }) {
  const schreibenMitSpalten = schreiberFuer({ ...SPALTE_JE_SCHLUESSEL, ...stammdatenSpalten });
  const staende = new Map();
  const offen = new Map();
  const letzte = new Map();

  function listenUebernehmen(tenantId, zeile) {
    const tenant = findTenant(requireState(), tenantId);
    if (!tenant || offen.has(tenantId)) return;
    tenant.newsletterRecipients = zeile.newsletter_recipients;
    tenant.newsletterConfirmMailLog = zeile.newsletter_confirm_mail_log;
  }

  function uebernehmen(tenantId, zeile) {
    const tenant = findTenant(requireState(), tenantId);
    if (!tenant || offen.has(tenantId)) return;
    const stand = Number(zeile.stand);
    if (stand <= (staende.get(tenantId) ?? KEIN_STAND)) return;
    staende.set(tenantId, stand);
    Object.assign(tenant, zeileZuSperre(zeile));
  }

  async function sperreLesen(tenantId) {
    await letzte.get(tenantId);
    const zeile = await runner.withClient((client) => sperreZeile(client, tenantId));
    if (zeile) uebernehmen(tenantId, zeile);
    const felder = zeileZuSperre(zeile ?? {});
    return { ...sperreAusZustand({ tenants: [{ id: tenantId, ...felder }] }, tenantId), felder: zeile ? felder : null };
  }

  function zurueckzaehlen(tenantId) {
    const uebrig = offen.get(tenantId) - 1;
    if (uebrig > 0) offen.set(tenantId, uebrig);
    else offen.delete(tenantId);
  }

  async function ablauf(tenantId, { aktion, uebernahme }) {
    let zeile;
    try {
      zeile = await einreihen(aktion);
    } catch (err) {
      protokoll.error(SCHREIBFEHLER, err.message);
      return false;
    } finally {
      zurueckzaehlen(tenantId);
    }
    uebernahme(tenantId, zeile);
    return true;
  }

  function schreiben(tenantId, schluessel) {
    const tenant = findTenant(requireState(), tenantId);
    if (!tenant) return Promise.resolve(true);
    const werte = Object.fromEntries(schluessel.map((key) => [key, tenant[key] ?? null]));
    offen.set(tenantId, (offen.get(tenantId) ?? 0) + 1);
    const vorgang = ablauf(tenantId, {
      aktion: (client) => schreibenMitSpalten(client, tenantId, werte),
      uebernahme: uebernehmen,
    });
    letzte.set(tenantId, vorgang);
    return vorgang;
  }

  function listeAendern(tenantId, aenderung) {
    offen.set(tenantId, (offen.get(tenantId) ?? 0) + 1);
    const vorgang = ablauf(tenantId, {
      aktion: (client) => listeSchreiben(client, tenantId, aenderung),
      uebernahme: listenUebernehmen,
    });
    letzte.set(tenantId, vorgang);
    return vorgang;
  }

  async function listenAbgleichen(filter) {
    await Promise.all([...letzte.values()]);
    const { sql, werte } = listenLesen(filter);
    const { rows } = await runner.withClient((client) => client.query(sql, werte));
    rows.forEach((zeile) => listenUebernehmen(zeile.id, zeile));
  }

  async function schreibenPflicht(tenantId, schluessel) {
    if (!(await schreiben(tenantId, schluessel))) throw new Error(NICHT_GESCHRIEBEN);
  }

  return {
    schreiben,
    schreibenPflicht,
    listeAendern,
    listenAbgleichen,
    sperreLesen,
    ...macheAboSql({ runner, schreibenMitSpalten }),
  };
}
