import {
  flushableMeterEvents,
  METER_FLUSH_SKIP,
  markMeterEventsSent,
  voiceMinutesUsedSince,
  planMinutesExceeded,
} from "../store/state-ops.js";
import { fehlerText } from "../utils/fehler-text.ts";
import { HTTP_BAD_REQUEST, HTTP_CONFLICT, HTTP_SERVER_ERROR } from "../utils/http.ts";
import { findPlan } from "../plans.ts";
import { resolvePeriodStartIso } from "./period.ts";
import { includedMinutesFor } from "./plan-caps.ts";

export function aggregateMeterEvents(events) {
  const byTenant = new Map();
  for (const e of events) {
    let byKind = byTenant.get(e.tenantId);
    if (!byKind) {
      byKind = new Map();
      byTenant.set(e.tenantId, byKind);
    }
    let agg = byKind.get(e.kind);
    if (!agg) {
      agg = { tenantId: e.tenantId, kind: e.kind, quantity: 0, costCents: 0, eventIds: [] };
      byKind.set(e.kind, agg);
    }
    agg.quantity += e.quantity;
    agg.costCents += e.costCents;
    agg.eventIds.push(e.id);
  }
  return [...byTenant.values()].flatMap((byKind) => [...byKind.values()]);
}

function meterIdempotencyKey({ tenantId, kind, eventIds }) {
  const minId = [...eventIds].sort()[0];
  return `meter_${tenantId}_${kind}_${minId}`;
}

const MELDUNG_FEHLER = "[meter] reportMeter fehlgeschlagen:";
const VORMERKUNG_FEHLER = "[meter] vormerkung fehlgeschlagen:";
const MARKE_FEHLER = "[meter] gesendet-marke fehlgeschlagen:";
const UNGEKLAERT = "[billing] meter ungeklaert:";

async function gelingt(fehlerMeldung, arbeit) {
  try {
    await arbeit();
    return true;
  } catch (err) {
    console.error(fehlerMeldung, fehlerText(err));
    return false;
  }
}

function sicherNichtGebucht({ providerStatus }) {
  return providerStatus >= HTTP_BAD_REQUEST && providerStatus < HTTP_SERVER_ERROR && providerStatus !== HTTP_CONFLICT;
}

async function reportiereBuendel(buendel, { billing, vormerkung }) {
  const { tenantId, kind, quantity, schluessel, neu } = buendel;
  try {
    await billing.reportMeter({ tenantRef: tenantId, kind, quantity, idempotencyKey: schluessel });
  } catch (err) {
    if (neu && sicherNichtGebucht(err)) await vormerkung.loesen(buendel);
    throw err;
  }
}

async function meldeBuendel(zustand, buendel, ziele) {
  if (!(await gelingt(MELDUNG_FEHLER, () => reportiereBuendel(buendel, ziele)))) return false;
  const markiert = await gelingt(MARKE_FEHLER, () => ziele.vormerkung.gesendet(buendel));
  if (markiert) markMeterEventsSent(zustand, buendel.eventIds);
  return markiert;
}

function haltZurueck({ tenantId, kind, schluessel, quantity }) {
  console.error(UNGEKLAERT, `mandant=${tenantId} art=${kind} schluessel=${schluessel} menge=${String(quantity)}`);
  return false;
}

async function meldeVorgemerkt(zustand, agg, { billing, vormerkung }) {
  let buendelListe;
  const vorgemerkt = await gelingt(VORMERKUNG_FEHLER, async () => {
    buendelListe = await vormerkung.vormerken(agg, (eventIds) => meterIdempotencyKey({ ...agg, eventIds }));
  });
  if (!vorgemerkt) return [false];
  const ergebnisse = [];
  for (const buendel of buendelListe) {
    ergebnisse.push(buendel.ungeklaert ? haltZurueck(buendel) : await meldeBuendel(zustand, buendel, { billing, vormerkung }));
  }
  return ergebnisse;
}

async function meldeUnmittelbar(zustand, agg, { billing, gesendet }) {
  const gemeldet = await gelingt(MELDUNG_FEHLER, async () => {
    await billing.reportMeter({
      tenantRef: agg.tenantId,
      kind: agg.kind,
      quantity: agg.quantity,
      costCents: agg.costCents,
      idempotencyKey: meterIdempotencyKey(agg),
    });
    markMeterEventsSent(zustand, agg.eventIds);
    gesendet?.(agg.eventIds);
  });
  return [gemeldet];
}

export async function flushMeters(s, { billing, flushEpochIso, gesendet, vormerkung }) {
  const { events, skipped, skipReason } = flushableMeterEvents(s, { flushEpochIso });
  if (skipReason === METER_FLUSH_SKIP.NO_EPOCH)
    console.warn(
      `[meter] kein Flush-Stichtag (BILLING_FLUSH_EPOCH) - nichts gemeldet, ${String(skipped)} Zeile(n) zurueckgehalten.`,
    );
  const melde = vormerkung ? meldeVorgemerkt : meldeUnmittelbar;
  let sent = 0;
  let failed = 0;
  for (const agg of aggregateMeterEvents(events)) {
    for (const gemeldet of await melde(s, agg, { billing, gesendet, vormerkung })) {
      if (gemeldet) sent++;
      else failed++;
    }
  }
  return { sent, failed, skipped, skipReason };
}

export function quotaView(
  s,
  { tenantId, planSlug, currentPeriodStart, currentPeriodEnd, periodCreditRevoked },
) {
  const plan = planSlug ? findPlan(planSlug) : null;
  if (!plan) return null;
  const includedMinutes = includedMinutesFor({ plan, subscription: { periodCreditRevoked } }) ?? 0;
  const periodStartIso = resolvePeriodStartIso({ currentPeriodStart, currentPeriodEnd });
  const exhausted = planMinutesExceeded(s, tenantId, { includedMinutes, periodStartIso });
  const usedMinutes = periodStartIso ? voiceMinutesUsedSince(s, tenantId, periodStartIso) : 0;
  const remainingMinutes = exhausted ? 0 : Math.max(0, includedMinutes - usedMinutes);
  return { includedMinutes, usedMinutes, remainingMinutes, exhausted };
}

export function tenantQuotaView(store, tenantId) {
  const { planSlug, currentPeriodStart, currentPeriodEnd, periodCreditRevoked } =
    store.tenantSubscription(tenantId);
  return quotaView(store.load(), {
    tenantId,
    planSlug,
    currentPeriodStart,
    currentPeriodEnd,
    periodCreditRevoked,
  });
}

const FULL_PERCENT = 100;

export function planUsagePercent(quota) {
  if (!quota) return null;
  if (quota.exhausted) return FULL_PERCENT;
  return Math.floor((quota.usedMinutes / quota.includedMinutes) * FULL_PERCENT);
}
