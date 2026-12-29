import { antworteJson, HTTP_OK } from "./hilfe.mjs";
import { aufGebaut, jetztS, kennung, lehneAb, liste, plusMonate } from "./stripe-bestand.mjs";
import { RECHNUNGEN, rechnungNeu } from "./stripe-rechnungen.mjs";
import { GELINGT, kenntAusgang } from "./stripe-zahlungen.mjs";

const NEUER_ZEITRAUM = "now";
const KEINE_TEILBETRAEGE = "none";
const NUR_BEI_ZAHLUNG = "pending_if_incomplete";
const WARTET_HOECHSTENS_S = 82_800;
const POSTEN_VORSATZ = "items[";
const EXPAND = "expand[]";
const ZAHLUNGSWEISE = "payment_behavior";
const VORSCHAU_FELDER = Object.freeze({
  posten: "subscription_details[items][0][id]",
  preis: "subscription_details[items][0][price]",
  anker: "subscription_details[billing_cycle_anchor]",
  verrechnung: "subscription_details[proration_behavior]",
  abzug: "invoice_items[0][unit_amount]",
  waehrung: "invoice_items[0][currency]",
  steuer: "invoice_items[0][tax_behavior]",
  rabattfaehig: "invoice_items[0][discountable]",
});
const WECHSEL_FELDER = Object.freeze({
  posten: "items[0][id]",
  preis: "items[0][price]",
  anker: "billing_cycle_anchor",
  verrechnung: "proration_behavior",
  abzug: "add_invoice_items[0][price_data][unit_amount]",
  waehrung: "add_invoice_items[0][price_data][currency]",
  steuer: "add_invoice_items[0][price_data][tax_behavior]",
  rabattfaehig: "add_invoice_items[0][discountable]",
  produkt: "add_invoice_items[0][price_data][product]",
  menge: "add_invoice_items[0][quantity]",
});
const ANGABEN_ZUM_ABZUG = ["abzug", "waehrung", "steuer", "rabattfaehig", "produkt"];
const NUR_SO_AM_ABZUG = Object.freeze({ steuer: "inclusive", rabattfaehig: "false", menge: "1" });

export const istTarifwechsel = (form) => [...form.keys()].some((name) => name.startsWith(POSTEN_VORSATZ));

const istGanzzahlOderFehlt = (wert) => wert === undefined || Number.isInteger(wert);
const istVorgabeVollstaendig = ({ price, total, amount_due: faellig, zahlung = GELINGT }) =>
  typeof price === "string" && istGanzzahlOderFehlt(total) && istGanzzahlOderFehlt(faellig) && kenntAusgang(zahlung);

function hindernisAmAbzug(angaben, felder) {
  const genannt = ANGABEN_ZUM_ABZUG.filter((name) => name in felder);
  if (genannt.every((name) => angaben[name] === null)) return null;
  const fehlend = genannt.find((name) => angaben[name] === null);
  if (fehlend) return `am Abzug fehlt ${felder[fehlend]}`;
  const anders = Object.keys(NUR_SO_AM_ABZUG).find((name) => name in felder && angaben[name] !== NUR_SO_AM_ABZUG[name]);
  if (anders) return `der Ersatz kennt am Abzug nur ${felder[anders]}=${NUR_SO_AM_ABZUG[anders]}`;
  return /^-[1-9]\d*$/.test(angaben.abzug) ? null : "der Ersatz kennt nur einen Abzug, also einen negativen Betrag";
}

function hindernisFuerWechsel({ posten, preis, anker, verrechnung, vorgabe }) {
  if (!posten) return "der Posten gehoert nicht zum Abo";
  if (vorgabe?.price !== preis) return "fuer diesen Preis ist keine Wechselvorschau vorgegeben";
  if (anker !== NEUER_ZEITRAUM) return `der Ersatz kennt nur billing_cycle_anchor=${NEUER_ZEITRAUM}`;
  return verrechnung === KEINE_TEILBETRAEGE ? null : `der Ersatz kennt nur proration_behavior=${KEINE_TEILBETRAEGE}`;
}

function hindernisFuerAuftrag(form) {
  const erlaubt = new Set([...Object.values(WECHSEL_FELDER), ZAHLUNGSWEISE, EXPAND]);
  const unbekannt = [...form.keys()].find((name) => !erlaubt.has(name));
  if (unbekannt) return `der Ersatz kennt das Feld ${unbekannt} am Tarifwechsel nicht`;
  return form.get(ZAHLUNGSWEISE) === NUR_BEI_ZAHLUNG ? null : `der Ersatz kennt nur ${ZAHLUNGSWEISE}=${NUR_BEI_ZAHLUNG}`;
}

const rechnungszeile = (amount, { abo, zeitraum, parent }) => ({
  id: kennung("il"),
  object: "line_item",
  amount,
  currency: abo.currency,
  discount_amounts: [],
  discountable: false,
  discounts: [],
  livemode: false,
  metadata: {},
  parent,
  period: zeitraum,
  quantity: 1,
  subtotal: amount,
});

const neuerZeitraum = (beginn) => ({ start: beginn, end: plusMonate(beginn, 1) });

function wechselrechnung(abo, { posten, abzug, neuerPreis, vorgabe }, { id, beginn, ...angaben }) {
  const { total = neuerPreis.unit_amount + abzug, amount_due = total } = vorgabe;
  const zeitraum = neuerZeitraum(beginn);
  const amPosten = { type: "subscription_item_details", subscription_item_details: { invoice_item: null, proration: false, proration_details: null, subscription: abo.id, subscription_item: posten.id } };
  const einmalig = { type: "invoice_item_details", invoice_item_details: { invoice_item: kennung("ii"), proration: false, proration_details: null, subscription: abo.id }, subscription_item_details: null };
  const zeilen = [rechnungszeile(total - abzug, { abo, zeitraum, parent: amPosten })];
  if (abzug < 0) zeilen.push(rechnungszeile(abzug, { abo, zeitraum, parent: einmalig }));
  return rechnungNeu({
    id,
    customer: abo.customer,
    parent: { type: "subscription_details", subscription_details: { subscription: abo.id } },
    automatic_tax: { enabled: abo.automatic_tax.enabled },
    currency: abo.currency,
    lines: liste(`${RECHNUNGEN}/${id}/lines`, zeilen),
    total,
    amount_due,
    ...angaben,
  });
}

export function erzeugeTarifwechsel({ abos, rechnungen, zahlungen, preisZu }) {
  const vorgaben = new Map();

  const wechselAus = (abo, form, felder) => {
    const angaben = Object.fromEntries(Object.entries(felder).map(([angabe, name]) => [angabe, form.get(name)]));
    const wechsel = {
      ...angaben,
      abzug: Number(angaben.abzug ?? 0),
      neuerPreis: preisZu(angaben.preis),
      posten: abo.items.data.find(({ id }) => id === angaben.posten),
      vorgabe: vorgaben.get(abo.id),
    };
    return { wechsel, hindernis: hindernisFuerWechsel(wechsel) ?? hindernisAmAbzug(angaben, felder) };
  };

  const verwirfWartenden = ({ pending_update: wartet, latest_invoice: letzte }) => {
    const rechnung = wartet && rechnungen.get(letzte);
    return rechnung?.status === "open" ? zahlungen.storniere(rechnung) : null;
  };

  return {
    vorgaben: { speicher: vorgaben, neu: (vorgabe) => vorgabe, istVollstaendig: istVorgabeVollstaendig },
    vorschau(antwort, abo, form) {
      const { wechsel, hindernis } = wechselAus(abo, form, VORSCHAU_FELDER);
      if (hindernis) return lehneAb(antwort, hindernis);
      return antworteJson(antwort, HTTP_OK, wechselrechnung(abo, wechsel, { id: kennung("upcoming_in"), beginn: jetztS(), status: "draft" }));
    },
    wechsle(abo, form) {
      const { wechsel, hindernis: amWechsel } = wechselAus(abo, form, WECHSEL_FELDER);
      const unzulaessig = hindernisFuerAuftrag(form) ?? amWechsel;
      if (unzulaessig) return { hindernis: unzulaessig };
      if (!aufGebaut(rechnungen) || !zahlungen.platzFrei()) return { voll: "zu viele Rechnungen" };
      const hindernis = verwirfWartenden(abo);
      if (hindernis) return { hindernis };
      const beginn = jetztS();
      const rechnung = wechselrechnung(abo, wechsel, { id: kennung("in"), beginn, status: "open", billing_reason: "subscription_update" });
      const { start, end } = neuerZeitraum(beginn);
      const periode = { current_period_start: start, current_period_end: end };
      const posten = abo.items.data.map((eintrag) => ({ ...eintrag, ...periode, ...(eintrag === wechsel.posten && { price: wechsel.neuerPreis }) }));
      rechnungen.set(rechnung.id, rechnung);
      abos.set(abo.id, { ...abo, latest_invoice: rechnung.id, pending_update: { billing_cycle_anchor: beginn, expires_at: beginn + WARTET_HOECHSTENS_S, subscription_items: posten } });
      zahlungen.zieheEin(rechnung, { ausgang: wechsel.vorgabe.zahlung, zahlungsmittel: abo.default_payment_method });
      return { danach: abos.get(abo.id) };
    },
  };
}
