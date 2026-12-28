import { antworteJson, HTTP_OK } from "./hilfe.mjs";
import { aufGebaut, fehltBeiStripe, jetztS, kennung, lehneAb, liste, stempel } from "./stripe-bestand.mjs";
import { aboDer, RECHNUNGEN } from "./stripe-rechnungen.mjs";

const LAEUFT = "processing";
export const GELINGT = "gelingt";
const STATUS_JE_AUSGANG = Object.freeze({ [GELINGT]: "succeeded", abgelehnt: "requires_payment_method", freigabe: "requires_action", laeuft: LAEUFT });

export const kenntAusgang = (ausgang) => Object.hasOwn(STATUS_JE_AUSGANG, ausgang);

function zahlungNeu({ amount_due: amount, currency, customer }, status) {
  const id = kennung("pi");
  return { id, object: "payment_intent", ...stempel(), amount, currency, customer, client_secret: `${id}_${kennung("secret")}`, status };
}

const versuchNeu = ({ id: rechnung, amount_due: betrag, currency }, zahlung) => ({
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

export function erzeugeZahlungen({ abos, rechnungen }) {
  const zahlungen = new Map();
  const versuche = new Map();

  const zahlungZu = (rechnungId) => zahlungen.get(versuche.get(rechnungId)?.payment.payment_intent);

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

  const bezahle = (rechnung) => {
    const { id, amount_due: betrag } = rechnung;
    beendeZahlung(id, { status: STATUS_JE_AUSGANG[GELINGT], versuch: { status: "paid", amount_paid: betrag, status_transitions: { canceled_at: null, paid_at: jetztS() } } });
    rechnungen.set(id, { ...rechnung, status: "paid", amount_paid: betrag, amount_remaining: 0 });
    beendeWechsel(rechnung, ({ items, pending_update: wartet }) => ({ items: { ...items, data: wartet.subscription_items } }));
  };

  return {
    speicher: zahlungen,
    platzFrei: () => Boolean(aufGebaut(zahlungen)),
    listeZu: (rechnungId) => liste(`${RECHNUNGEN}/${rechnungId}/payments`, versuche.has(rechnungId) ? [versuche.get(rechnungId)] : []),
    zieheEin(rechnung, ausgang) {
      const zahlung = zahlungNeu(rechnung, STATUS_JE_AUSGANG[ausgang]);
      zahlungen.set(zahlung.id, zahlung);
      versuche.set(rechnung.id, versuchNeu(rechnung, zahlung));
      if (ausgang === GELINGT) bezahle(rechnung);
    },
    storniere(rechnung) {
      const { id, status } = rechnung;
      if (status !== "open") return `nur eine offene Rechnung laesst sich stornieren, diese ist ${status}`;
      if (zahlungZu(id)?.status === LAEUFT) return "solange die Zahlung laeuft, laesst sich die Rechnung nicht stornieren";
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
