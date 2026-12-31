import { antworteJson, HTTP_OK } from "./hilfe.mjs";
import { fehltBeiStripe, kennung, lehneAb, liste, stempel, WAEHRUNG, zeigeAufgeklappt } from "./stripe-bestand.mjs";

export const RECHNUNGEN = "/v1/invoices";
const WECHSEL_VORSATZ = "subscription_details[";
const ZAHLUNGEN = "payments";
const TESTENDE_OHNE_RECHNUNG = new Set(["pause", "cancel"]);
const PROZENT = 100;
const MIT_STEUER_PROZENT = 119;

export function rechnungNeu({ id = kennung("in"), ...angaben }) {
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

export const aboDer = (rechnung) => rechnung.parent?.subscription_details?.subscription;

const nettoVon = (posten) => posten.reduce((summe, { price, quantity }) => summe + price.unit_amount * quantity, 0);

const stammtAusAbo = (abo) => ({ type: "subscription_details", subscription_details: { subscription: abo.id } });

export const ersteRechnung = (abo) =>
  rechnungNeu({ customer: abo.customer, parent: stammtAusAbo(abo), billing_reason: "subscription_create", currency: abo.currency, total: nettoVon(abo.items.data) });

function naechsteRechnung(abo, { zeitplan, preisZu }) {
  const [{ current_period_start: beginn, current_period_end: ende }] = abo.items.data;
  const folgephase = zeitplan?.phases.find((phase) => phase.start_date <= ende && ende < phase.end_date);
  const folgeposten = folgephase?.items.map((posten) => ({ ...posten, price: preisZu(posten.price) }));
  const netto = nettoVon(folgeposten ?? abo.items.data);
  const total = abo.automatic_tax.enabled ? Math.round((netto * MIT_STEUER_PROZENT) / PROZENT) : netto;
  return rechnungNeu({
    id: kennung("upcoming_in"),
    customer: abo.customer,
    parent: stammtAusAbo(abo),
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

function testphaseEndetOhneRechnung(abo, kunden) {
  const mittel = abo.default_payment_method ?? kunden.get(abo.customer)?.invoice_settings.default_payment_method;
  return abo.status === "trialing" && !mittel && TESTENDE_OHNE_RECHNUNG.has(abo.trial_settings?.end_behavior.missing_payment_method);
}

export function erzeugeRechnungen({ kunden, abos, zeitplaene, rechnungen, zahlungen, preisZu, wechselvorschau }) {
  const zeigeNaechste = (antwort, abo, zeitplan) =>
    testphaseEndetOhneRechnung(abo, kunden)
      ? lehneAb(antwort, "Die Testphase endet ohne Zahlungsmittel mit Pause oder Kündigung, es gibt keine nächste Rechnung")
      : antworteJson(antwort, HTTP_OK, naechsteRechnung(abo, { zeitplan, preisZu }));

  return {
    liste(antwort, abfrage) {
      const [kunde, abo, status] = ["customer", "subscription", "status"].map((name) => abfrage.get(name));
      const treffer = [...rechnungen.values()]
        .filter((rechnung) => (!kunde || rechnung.customer === kunde) && (!abo || aboDer(rechnung) === abo) && (!status || rechnung.status === status))
        .sort((eine, andere) => andere.created - eine.created);
      return antworteJson(antwort, HTTP_OK, liste(RECHNUNGEN, treffer));
    },
    zeige(antwort, id, abfrage) {
      const rechnung = rechnungen.get(id);
      if (!rechnung) return fehltBeiStripe(antwort);
      const mitZahlungen = abfrage.getAll("expand[]").some((pfad) => pfad.split(".")[0] === ZAHLUNGEN);
      const objekt = mitZahlungen ? { ...rechnung, [ZAHLUNGEN]: zahlungen.listeZu(id) } : rechnung;
      return zeigeAufgeklappt(antwort, { verweise: { payment_intent: zahlungen.speicher }, abfrage, objekt });
    },
    storniere(antwort, id) {
      const rechnung = rechnungen.get(id);
      if (!rechnung) return fehltBeiStripe(antwort);
      const hindernis = zahlungen.storniere(rechnung);
      return hindernis ? lehneAb(antwort, hindernis) : antworteJson(antwort, HTTP_OK, rechnungen.get(id));
    },
    vorschau(antwort, roh) {
      const form = new URLSearchParams(roh);
      const zeitplan = zeitplaene.get(form.get("schedule"));
      const abo = abos.get(zeitplan ? zeitplan.subscription : form.get("subscription"));
      if (!abo) return fehltBeiStripe(antwort);
      const istWechsel = [...form.keys()].some((name) => name.startsWith(WECHSEL_VORSATZ));
      return istWechsel ? wechselvorschau(antwort, abo, form) : zeigeNaechste(antwort, abo, zeitplan);
    },
  };
}
