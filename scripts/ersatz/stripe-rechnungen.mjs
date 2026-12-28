import { antworteJson, HTTP_OK } from "./hilfe.mjs";
import { fehltBeiStripe, kennung, lehneAb, liste, stempel, WAEHRUNG } from "./stripe-bestand.mjs";

const RECHNUNGEN = "/v1/invoices";
const WECHSEL_VORSATZ = "subscription_details[";
const SOFORT = "always_invoice";
const PROZENT = 100;
const MIT_STEUER_PROZENT = 119;

function rechnungNeu({ id = kennung("in"), ...angaben }) {
  const { status = "paid", total = 0, amount_due: faellig = total, amount_remaining: offen = status === "paid" ? 0 : faellig } = angaben;
  const zeit = stempel();
  const erstellt = angaben.created ?? zeit.created;
  return {
    id,
    object: "invoice",
    ...zeit,
    amount_due: faellig,
    amount_overpaid: 0,
    amount_paid: faellig - offen,
    amount_paid_off_stripe: 0,
    amount_remaining: offen,
    amount_shipping: 0,
    attempt_count: 0,
    attempted: false,
    auto_advance: false,
    automatic_tax: { enabled: false },
    collection_method: "charge_automatically",
    currency: WAEHRUNG,
    default_tax_rates: [],
    discounts: [],
    issuer: { type: "self" },
    lines: liste(`${RECHNUNGEN}/${id}/lines`, []),
    metadata: {},
    parent: null,
    payment_settings: {},
    period_end: erstellt,
    period_start: erstellt,
    post_payment_credit_notes_amount: 0,
    pre_payment_credit_notes_amount: 0,
    starting_balance: 0,
    status,
    status_transitions: {},
    subtotal: total,
    total,
    ...angaben,
  };
}

const aboDer = (rechnung) => rechnung.parent?.subscription_details?.subscription;

const nettoVon = (posten) => posten.reduce((summe, { price, quantity }) => summe + price.unit_amount * quantity, 0);

function naechsteRechnung(abo, { zeitplan, preisZu }) {
  const [{ current_period_start: beginn, current_period_end: ende }] = abo.items.data;
  const folgephase = zeitplan?.phases.find((phase) => phase.start_date <= ende && ende < phase.end_date);
  const folgeposten = folgephase?.items.map((posten) => ({ ...posten, price: preisZu(posten.price) }));
  const netto = nettoVon(folgeposten ?? abo.items.data);
  const total = abo.automatic_tax.enabled ? Math.round((netto * MIT_STEUER_PROZENT) / PROZENT) : netto;
  return rechnungNeu({
    id: kennung("upcoming_in"),
    customer: abo.customer,
    parent: { type: "subscription_details", subscription_details: { subscription: abo.id } },
    automatic_tax: { enabled: abo.automatic_tax.enabled },
    created: ende,
    currency: abo.currency,
    period_start: beginn,
    period_end: ende,
    status: "draft",
    subtotal: netto,
    total,
  });
}

const istWechselvorschauVollstaendig = ({ price, total, amount_due: faellig }) => typeof price === "string" && Number.isInteger(total) && Number.isInteger(faellig);

function wechselAus(form) {
  const angabe = (name) => form.get(`${WECHSEL_VORSATZ}${name}`);
  return {
    posten: angabe("items][0][id]"),
    preis: angabe("items][0][price]"),
    verrechnung: angabe("proration_behavior]"),
    zeitpunkt: Number(angabe("proration_date]")),
  };
}

function hindernisFuerWechsel({ preis, verrechnung, zeitpunkt }, { posten, vorgabe }) {
  if (!posten) return "der Posten gehoert nicht zum Abo";
  if (vorgabe?.price !== preis) return "fuer diesen Preis ist keine Wechselvorschau vorgegeben";
  if (verrechnung !== SOFORT) return `der Ersatz kennt nur proration_behavior=${SOFORT}`;
  const inPeriode = zeitpunkt >= posten.current_period_start && zeitpunkt < posten.current_period_end;
  return inPeriode ? null : "proration_date liegt nicht in der laufenden Periode";
}

const teilbetrag = (amount, { abo, posten, zeitpunkt }) => ({
  id: kennung("il"),
  object: "line_item",
  amount,
  currency: abo.currency,
  discountable: false,
  discounts: [],
  livemode: false,
  metadata: {},
  parent: { type: "subscription_item_details", subscription_item_details: { proration: true, subscription: abo.id, subscription_item: posten.id } },
  period: { start: zeitpunkt, end: posten.current_period_end },
  quantity: posten.quantity,
  subtotal: amount,
});

function wechselrechnung(abo, { posten, zeitpunkt, vorgabe: { total, amount_due } }) {
  const { current_period_start: beginn, current_period_end: ende } = posten;
  const gutschrift = Math.round((nettoVon([posten]) * (ende - zeitpunkt)) / (ende - beginn));
  const zeilen = [-gutschrift, total + gutschrift].map((betrag) => teilbetrag(betrag, { abo, posten, zeitpunkt }));
  const id = kennung("upcoming_in");
  return rechnungNeu({
    id,
    customer: abo.customer,
    parent: { type: "subscription_details", subscription_details: { subscription: abo.id } },
    automatic_tax: { enabled: abo.automatic_tax.enabled },
    created: zeitpunkt,
    currency: abo.currency,
    lines: liste(`${RECHNUNGEN}/${id}/lines`, zeilen),
    status: "draft",
    total,
    amount_due,
  });
}

export function erzeugeRechnungen({ abos, zeitplaene, preisZu }) {
  const rechnungen = new Map();
  const wechselvorschauen = new Map();
  const wechselvorschau = (antwort, abo, wechsel) => {
    const posten = abo.items.data.find(({ id }) => id === wechsel.posten);
    const vorgabe = wechselvorschauen.get(abo.id);
    const hindernis = hindernisFuerWechsel(wechsel, { posten, vorgabe });
    return hindernis ? lehneAb(antwort, hindernis) : antworteJson(antwort, HTTP_OK, wechselrechnung(abo, { posten, vorgabe, zeitpunkt: wechsel.zeitpunkt }));
  };

  return {
    bestand: {
      rechnungen: { speicher: rechnungen, neu: rechnungNeu },
      wechselvorschauen: { speicher: wechselvorschauen, neu: (vorgabe) => vorgabe, istVollstaendig: istWechselvorschauVollstaendig },
    },
    liste(antwort, abfrage) {
      const [kunde, abo, status] = ["customer", "subscription", "status"].map((name) => abfrage.get(name));
      const treffer = [...rechnungen.values()]
        .filter((rechnung) => (!kunde || rechnung.customer === kunde) && (!abo || aboDer(rechnung) === abo) && (!status || rechnung.status === status))
        .sort((eine, andere) => andere.created - eine.created);
      return antworteJson(antwort, HTTP_OK, liste(RECHNUNGEN, treffer));
    },
    storniere(antwort, id) {
      const rechnung = rechnungen.get(id);
      if (!rechnung) return fehltBeiStripe(antwort);
      if (rechnung.status !== "open") return lehneAb(antwort, `nur eine offene Rechnung laesst sich stornieren, diese ist ${rechnung.status}`);
      const storniert = { ...rechnung, status: "void" };
      const abo = abos.get(aboDer(rechnung));
      if (abo?.latest_invoice === id) abos.set(abo.id, { ...abo, pending_update: null });
      rechnungen.set(id, storniert);
      return antworteJson(antwort, HTTP_OK, storniert);
    },
    vorschau(antwort, roh) {
      const form = new URLSearchParams(roh);
      const zeitplan = zeitplaene.get(form.get("schedule"));
      const abo = abos.get(zeitplan ? zeitplan.subscription : form.get("subscription"));
      if (!abo) return fehltBeiStripe(antwort);
      const istWechsel = [...form.keys()].some((name) => name.startsWith(WECHSEL_VORSATZ));
      return istWechsel ? wechselvorschau(antwort, abo, wechselAus(form)) : antworteJson(antwort, HTTP_OK, naechsteRechnung(abo, { zeitplan, preisZu }));
    },
  };
}
