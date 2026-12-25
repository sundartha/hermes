import { jetztMs } from "../../src/utils/zeitquelle.ts";
import { STRIPE_FREIGABE_ENDUNG } from "../gemeinsam/erfundene-geheimnisse.js";

export const AUF_WUNSCH = Symbol("nur mit expand in der Antwort");

export const ZAHLUNG = Object.freeze({
  GELINGT: "gelingt",
  ABGELEHNT: "Karte abgelehnt",
  FREIGABE: "Bank verlangt Freigabe",
  LAEUFT: "läuft noch",
  ABO_HINKT_NACH: "bezahlt, das Abo zeigt noch den alten Tarif",
});

const ZAHLUNGSSTATUS = Object.freeze({
  [ZAHLUNG.GELINGT]: "succeeded",
  [ZAHLUNG.ABGELEHNT]: "requires_payment_method",
  [ZAHLUNG.FREIGABE]: "requires_action",
  [ZAHLUNG.LAEUFT]: "processing",
  [ZAHLUNG.ABO_HINKT_NACH]: "succeeded",
});

const NUR_BEI_ZAHLUNG = "pending_if_incomplete";
const MIT_AUSSTEHENDER_AENDERUNG = /^(expand|items|payment_behavior|proration_behavior|proration_date)(\[|$)/;
const ABO_ZU_ENDE = new Set(["canceled", "incomplete_expired"]);
const GUELTIG_S = 23 * 3600;
const MS_PER_S = 1000;

const jetztS = () => Math.floor(jetztMs() / MS_PER_S);

function zahlungZu(rechnung, hinterlegt) {
  const [eintrag] = rechnung[AUF_WUNSCH]?.payments.data ?? [];
  return hinterlegt.get(eintrag?.payment.payment_intent);
}

export function zahlungAbbrechen(rechnung, hinterlegt) {
  const zahlung = zahlungZu(rechnung, hinterlegt);
  if (zahlung?.status === "processing") return "You cannot void this invoice while its payment is processing.";
  if (zahlung) zahlung.status = "canceled";
  return null;
}

function ablehnungDesWechsels(abo, felder, hinterlegt) {
  if (ABO_ZU_ENDE.has(abo.status)) return "A canceled subscription can only update its cancellation_details and metadata.";
  const unzulaessig = [...felder.keys()].find((name) => !MIT_AUSSTEHENDER_AENDERUNG.test(name));
  if (unzulaessig) return `payment_behavior=${NUR_BEI_ZAHLUNG} does not support ${unzulaessig}`;
  if (!hinterlegt.has(felder.get("items[0][price]"))) return "No such price";
  const [{ current_period_start: beginn, current_period_end: ende }] = abo.items.data;
  const zeitpunkt = Number(felder.get("proration_date") ?? beginn);
  return zeitpunkt >= beginn && zeitpunkt < ende ? null : "proration_date must be within the current subscription period";
}

export function wechselkasse({ hinterlegt, rechnungen, betragZu, zahlungen = [ZAHLUNG.GELINGT] }) {
  const ausgaenge = [...zahlungen];
  const vorgaenge = [];

  function rechnungStellen(abo, zeitpunkt, ausgang) {
    const nummer = vorgaenge.length + 1;
    const zahlung = { id: `pi_wechsel_${nummer}`, object: "payment_intent", status: ZAHLUNGSSTATUS[ausgang], last_payment_error: null };
    zahlung.client_secret = `${zahlung.id}${STRIPE_FREIGABE_ENDUNG}`;
    if (ausgang === ZAHLUNG.ABGELEHNT) zahlung.last_payment_error = { type: "card_error", code: "card_declined", decline_code: "insufficient_funds" };
    const bezahlt = zahlung.status === "succeeded";
    const { total, amount_due } = betragZu(zeitpunkt);
    const rechnung = {
      id: `in_wechsel_${nummer}`,
      object: "invoice",
      customer: abo.customer,
      created: jetztS(),
      billing_reason: "subscription_update",
      parent: { type: "subscription_details", subscription_details: { subscription: abo.id } },
      currency: "eur",
      total,
      amount_due,
      amount_paid: bezahlt ? amount_due : 0,
      amount_remaining: bezahlt ? 0 : amount_due,
      status: bezahlt ? "paid" : "open",
      invoice_pdf: null,
      [AUF_WUNSCH]: {
        confirmation_secret: { type: "payment_intent", client_secret: zahlung.client_secret },
        payments: {
          object: "list",
          has_more: false,
          data: [{ id: `inpay_wechsel_${nummer}`, object: "invoice_payment", status: bezahlt ? "paid" : "open", payment: { type: "payment_intent", payment_intent: zahlung.id } }],
        },
      },
    };
    hinterlegt.set(zahlung.id, zahlung).set(rechnung.id, rechnung);
    rechnungen.push(rechnung);
    return { rechnung, zahlung };
  }

  function posten(abo, felder) {
    const preis = hinterlegt.get(felder.get("items[0][price]"));
    const bisher = abo.items.data.find(({ id }) => id === felder.get("items[0][id]"));
    if (bisher) bisher.price = preis;
    else abo.items.data.push({ ...abo.items.data[0], id: "si_zusaetzlich", price: preis });
  }

  function vorigenWechselVerwerfen(abo) {
    const vorige = abo.pending_update && hinterlegt.get(abo.latest_invoice);
    if (vorige?.status !== "open") return;
    zahlungAbbrechen(vorige, hinterlegt);
    vorige.status = "void";
  }

  function umstellen(abo, felder) {
    const ablehnung = ablehnungDesWechsels(abo, felder, hinterlegt);
    if (ablehnung) return ablehnung;
    const uebernehmen = () => {
      posten(abo, felder);
      Object.assign(abo, { pending_update: null });
    };
    if (felder.get("proration_behavior") !== "always_invoice") {
      uebernehmen();
      return null;
    }
    vorigenWechselVerwerfen(abo);
    const jetzt = jetztS();
    const ausgang = ausgaenge.length > 1 ? ausgaenge.shift() : ausgaenge[0];
    const vorgang = { ...rechnungStellen(abo, Number(felder.get("proration_date") ?? jetzt), ausgang), uebernehmen };
    vorgaenge.push(vorgang);
    Object.assign(abo, {
      latest_invoice: vorgang.rechnung.id,
      pending_update: { expires_at: jetzt + GUELTIG_S, subscription_items: [{ id: felder.get("items[0][id]"), price: felder.get("items[0][price]") }] },
    });
    const ohneVorbehalt = felder.get("payment_behavior") !== NUR_BEI_ZAHLUNG;
    if (ohneVorbehalt || ausgang === ZAHLUNG.GELINGT) uebernehmen();
    if (ohneVorbehalt && vorgang.rechnung.status === "open") Object.assign(abo, { status: "past_due" });
    return null;
  }

  function zahlungAbschliessen(clientSecret = vorgaenge.at(-1)?.zahlung.client_secret) {
    const vorgang = vorgaenge.find(({ zahlung }) => zahlung.client_secret === clientSecret);
    if (!vorgang) throw new Error("Zu dieser Freigabe gibt es bei Stripe keine Zahlung");
    const { rechnung, zahlung, uebernehmen } = vorgang;
    if (rechnung.status === "void") throw new Error("Diese Zahlung ist storniert, der Kunde kann sie nicht mehr freigeben");
    zahlung.status = "succeeded";
    Object.assign(rechnung, { status: "paid", amount_paid: rechnung.amount_due, amount_remaining: 0 });
    uebernehmen();
  }

  return { umstellen, zahlungAbschliessen, wechselrechnungen: () => vorgaenge.map(({ rechnung }) => rechnung) };
}
