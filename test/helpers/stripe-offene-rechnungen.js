import { STRIPE_FREIGABE_ENDUNG } from "../gemeinsam/erfundene-geheimnisse.js";
import { AUF_WUNSCH, ZAHLUNG } from "./stripe-wechsel-zahlung.js";

const FILTER = /^(customer|subscription|status|limit|expand\[\d*\])$/;
const ANGABEN_ZUR_ZAHLUNG = /^(payment_method|off_session|expand\[\d*\])$/;
const ZAHLUNG_OFFEN = new Set(["past_due", "unpaid"]);
const HTTP_FALSCHE_ANFRAGE = 400;
const HTTP_ZAHLUNG_NOETIG = 402;

const abgelehnt = (message, code) => Response.json({ error: { type: "invalid_request_error", code, message } }, { status: HTTP_FALSCHE_ANFRAGE });
const aboDer = (rechnung) => rechnung.parent?.subscription_details?.subscription ?? null;

export function rechnungsliste(rechnungen, felder) {
  const unbekannt = [...felder.keys()].find((name) => !FILTER.test(name));
  if (unbekannt) throw new Error(`Testaufbau: den Filter ${unbekannt} bildet die Attrappe nicht nach`);
  const passt = (name, wert) => !felder.has(name) || felder.get(name) === wert;
  return rechnungen
    .filter((rechnung) => passt("customer", rechnung.customer) && passt("subscription", aboDer(rechnung)) && passt("status", rechnung.status))
    .sort((links, rechts) => rechts.created - links.created);
}

export function mitGescheiterterZahlung(rechnung) {
  const zahlung = {
    id: `pi_${rechnung.id}`,
    object: "payment_intent",
    status: "requires_payment_method",
    client_secret: `pi_${rechnung.id}${STRIPE_FREIGABE_ENDUNG}`,
  };
  const eintrag = { id: `inpay_${rechnung.id}`, object: "invoice_payment", status: "open", payment: { type: "payment_intent", payment_intent: zahlung.id } };
  return { zahlung, rechnung: { ...rechnung, status: "open", amount_paid: 0, amount_remaining: rechnung.amount_due, payments: { object: "list", has_more: false, data: [eintrag] } } };
}

export function rechnungseinzug({ hinterlegt, abos, einzuege = [ZAHLUNG.GELINGT] }) {
  const ausgaenge = [...einzuege];
  const eingezogen = [];
  const inBearbeitung = new Map();
  const zahlungZu = (rechnung) => {
    const [eintrag] = (rechnung.payments ?? rechnung[AUF_WUNSCH]?.payments)?.data ?? [];
    return hinterlegt.get(eintrag?.payment.payment_intent) ?? {};
  };

  function verbuchen(rechnung, mittel) {
    zahlungZu(rechnung).status = "succeeded";
    Object.assign(rechnung, { status: "paid", amount_paid: rechnung.amount_due, amount_remaining: 0 });
    eingezogen.push({ rechnung: rechnung.id, mittel });
    for (const abo of abos) if (abo.latest_invoice === rechnung.id && ZAHLUNG_OFFEN.has(abo.status)) abo.status = "active";
  }

  function kartenfehler(zahlung, { status, code, message }) {
    Object.assign(zahlung, { status });
    return Response.json({ error: { type: "card_error", code, message, payment_intent: zahlung } }, { status: HTTP_ZAHLUNG_NOETIG });
  }

  function versuchen(rechnung, { mittel, kundeIstDa }) {
    const ausgang = ausgaenge.length > 1 ? ausgaenge.shift() : ausgaenge[0];
    const zahlung = zahlungZu(rechnung);
    if (ausgang === ZAHLUNG.ABGELEHNT) return kartenfehler(zahlung, { status: "requires_payment_method", code: "card_declined", message: "Your card was declined." });
    if (ausgang === ZAHLUNG.FREIGABE && !kundeIstDa) {
      return kartenfehler(zahlung, { status: "requires_payment_method", code: "authentication_required", message: "The customer is off-session and cannot authenticate." });
    }
    inBearbeitung.set(rechnung.id, mittel);
    if (ausgang === ZAHLUNG.FREIGABE) {
      return kartenfehler(zahlung, { status: "requires_action", code: "invoice_payment_intent_requires_action", message: "This payment requires additional user action." });
    }
    if (ausgang === ZAHLUNG.LAEUFT) zahlung.status = "processing";
    else verbuchen(rechnung, mittel);
    return Response.json(rechnung);
  }

  function bezahlen(rechnung, felder) {
    const unbekannt = [...felder.keys()].find((name) => !ANGABEN_ZUR_ZAHLUNG.test(name));
    if (unbekannt) return abgelehnt(`Testaufbau: ${unbekannt} beim Bezahlen bildet die Attrappe nicht nach`);
    if (rechnung.status === "paid") return abgelehnt("Invoice is already paid", "invoice_already_paid");
    if (rechnung.status !== "open") return abgelehnt(`This invoice is ${rechnung.status} and can no longer be paid.`);
    if (zahlungZu(rechnung).status === "processing") return abgelehnt("This invoice's payment is already processing.");
    const mittel = felder.get("payment_method") ?? abos.find(({ id }) => id === aboDer(rechnung))?.default_payment_method;
    return versuchen(rechnung, { mittel, kundeIstDa: felder.get("off_session") === "false" });
  }

  function abschliessen(kennung) {
    const rechnung = hinterlegt.get(kennung);
    if (!inBearbeitung.has(kennung) || rechnung.status !== "open") throw new Error(`Testaufbau: für ${kennung} wartet keine Zahlung`);
    verbuchen(rechnung, inBearbeitung.get(kennung));
  }

  return {
    bezahlen,
    eingezogen: () => eingezogen,
    monatszahlungAbschliessen: abschliessen,
    selbstEinziehen: (kennung, mittel) => verbuchen(hinterlegt.get(kennung), mittel),
  };
}
