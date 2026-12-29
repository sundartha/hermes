import { antworteJson, HTTP_OK } from "./hilfe.mjs";
import { aufGebaut, fehltBeiStripe, jetztS, kennung, lehneAb, liste, stempel } from "./stripe-bestand.mjs";
import { aboDer, RECHNUNGEN } from "./stripe-rechnungen.mjs";

const LAEUFT = "processing";
export const GELINGT = "gelingt";
export const ABGELEHNT = "abgelehnt";
export const FREIGABE = "freigabe";
const STATUS_JE_AUSGANG = Object.freeze({ [GELINGT]: "succeeded", [ABGELEHNT]: "requires_payment_method", [FREIGABE]: "requires_action", laeuft: LAEUFT });
const UEBERFAELLIG = new Set(["past_due", "unpaid"]);

export const kenntAusgang = (ausgang) => Object.hasOwn(STATUS_JE_AUSGANG, ausgang);

function zahlungNeu({ amount_remaining: amount, currency, customer }) {
  const id = kennung("pi");
  return { id, object: "payment_intent", ...stempel(), amount, currency, customer, client_secret: `${id}_${kennung("secret")}` };
}

const versuchNeu = ({ id: rechnung, amount_remaining: betrag, currency }, zahlung) => ({
  id: kennung("inpay"),
  object: "invoice_payment",
  ...stempel(),
  amount_paid: null,
  amount_requested: betrag,
  currency,
  invoice: rechnung,
  is_default: true,
  payment: { type: "payment_intent", payment_intent: zahlung.id },
  status: "open",
  status_transitions: { canceled_at: null, paid_at: null },
});

function mitWartendemWechsel({ items, cancel_at_period_end: zumEnde, cancel_at: am, pending_update: { billing_cycle_anchor: anker, subscription_items: posten } }) {
  const [{ current_period_end: ende }] = posten;
  return { items: { ...items, data: posten }, billing_cycle_anchor: anker, cancel_at: zumEnde ? ende : am };
}

export function erzeugeZahlungen({ abos, rechnungen }) {
  const zahlungen = new Map();
  const versuche = new Map();

  const zahlungZu = (rechnungId) => zahlungen.get(versuche.get(rechnungId)?.payment.payment_intent);
  const laeuftFuer = (rechnungId) => zahlungZu(rechnungId)?.status === LAEUFT;

  const beendeZahlung = (rechnungId, { status, versuch }) => {
    const zahlung = zahlungZu(rechnungId);
    if (!zahlung) return;
    zahlungen.set(zahlung.id, { ...zahlung, status });
    versuche.set(rechnungId, { ...versuche.get(rechnungId), ...versuch });
  };

  const beendeWechsel = (rechnung, aenderung) => {
    const abo = abos.get(aboDer(rechnung));
    if (abo?.pending_update && abo.latest_invoice === rechnung.id) abos.set(abo.id, { ...abo, ...aenderung(abo), pending_update: null });
  };

  const reaktiviere = (rechnung) => {
    const abo = abos.get(aboDer(rechnung));
    if (abo?.latest_invoice === rechnung.id && UEBERFAELLIG.has(abo.status)) abos.set(abo.id, { ...abo, status: "active" });
  };

  const bezahle = (rechnung) => {
    const { id, amount_due: betrag, amount_remaining: offen } = rechnung;
    beendeZahlung(id, { status: STATUS_JE_AUSGANG[GELINGT], versuch: { status: "paid", amount_paid: offen, status_transitions: { canceled_at: null, paid_at: jetztS() } } });
    rechnungen.set(id, { ...rechnung, status: "paid", amount_paid: betrag, amount_remaining: 0 });
    beendeWechsel(rechnung, mitWartendemWechsel);
    reaktiviere(rechnung);
  };

  const zieheEin = (rechnung, { ausgang = GELINGT, zahlungsmittel = null }) => {
    const zahlung = { ...(zahlungZu(rechnung.id) ?? zahlungNeu(rechnung)), payment_method: zahlungsmittel, status: STATUS_JE_AUSGANG[ausgang] };
    zahlungen.set(zahlung.id, zahlung);
    if (!versuche.has(rechnung.id)) versuche.set(rechnung.id, versuchNeu(rechnung, zahlung));
    if (ausgang === GELINGT) bezahle(rechnung);
    return zahlung;
  };

  return {
    speicher: zahlungen,
    platzFrei: (rechnungId) => versuche.has(rechnungId) || Boolean(aufGebaut(zahlungen)),
    laeuftFuer,
    listeZu: (rechnungId) => liste(`${RECHNUNGEN}/${rechnungId}/payments`, versuche.has(rechnungId) ? [versuche.get(rechnungId)] : []),
    zieheEin,
    bereiteVor: (rechnung) => zieheEin(rechnung, { ausgang: ABGELEHNT }),
    storniere(rechnung) {
      const { id, status } = rechnung;
      if (status !== "open") return `nur eine offene Rechnung laesst sich stornieren, diese ist ${status}`;
      if (laeuftFuer(id)) return "solange die Zahlung laeuft, laesst sich die Rechnung nicht stornieren";
      beendeZahlung(id, { status: "canceled", versuch: { status: "canceled", status_transitions: { canceled_at: jetztS(), paid_at: null } } });
      rechnungen.set(id, { ...rechnung, status: "void" });
      beendeWechsel(rechnung, () => ({}));
      return null;
    },
    schliesseAb(antwort, { client_secret: geheimnis }) {
      const zahlung = [...zahlungen.values()].find(({ client_secret: eigenes }) => eigenes === geheimnis);
      if (!zahlung) return fehltBeiStripe(antwort);
      const { invoice } = [...versuche.values()].find(({ payment }) => payment.payment_intent === zahlung.id);
      const rechnung = rechnungen.get(invoice);
      if (rechnung.status !== "open") return lehneAb(antwort, `die Rechnung der Zahlung ist nicht offen, sondern ${rechnung.status}`);
      bezahle(rechnung);
      return antworteJson(antwort, HTTP_OK, rechnungen.get(invoice));
    },
  };
}
