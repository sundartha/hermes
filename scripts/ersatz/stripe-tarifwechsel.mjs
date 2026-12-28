import { antworteJson, HTTP_OK } from "./hilfe.mjs";
import { aufGebaut, jetztS, kennung, lehneAb, liste } from "./stripe-bestand.mjs";
import { nettoVon, RECHNUNGEN, rechnungNeu } from "./stripe-rechnungen.mjs";
import { GELINGT, kenntAusgang } from "./stripe-zahlungen.mjs";

const SOFORT = "always_invoice";
const NUR_BEI_ZAHLUNG = "pending_if_incomplete";
const WARTET_HOECHSTENS_S = 82_800;
const POSTEN_VORSATZ = "items[";
const EXPAND = "expand[]";
const ZAHLUNGSWEISE = "payment_behavior";
const VORSCHAU_FELDER = Object.freeze({
  posten: "subscription_details[items][0][id]",
  preis: "subscription_details[items][0][price]",
  verrechnung: "subscription_details[proration_behavior]",
  zeitpunkt: "subscription_details[proration_date]",
});
const WECHSEL_FELDER = Object.freeze({ posten: "items[0][id]", preis: "items[0][price]", verrechnung: "proration_behavior", zeitpunkt: "proration_date" });
const ERLAUBT = new Set([...Object.values(WECHSEL_FELDER), ZAHLUNGSWEISE, EXPAND]);

export const istTarifwechsel = (form) => [...form.keys()].some((name) => name.startsWith(POSTEN_VORSATZ));

const istVorgabeVollstaendig = ({ price, total, amount_due: faellig, zahlung = GELINGT }) =>
  typeof price === "string" && Number.isInteger(total) && Number.isInteger(faellig) && kenntAusgang(zahlung);

function hindernisFuerWechsel({ posten, preis, verrechnung, zeitpunkt, vorgabe }) {
  if (!posten) return "der Posten gehoert nicht zum Abo";
  if (vorgabe?.price !== preis) return "fuer diesen Preis ist keine Wechselvorschau vorgegeben";
  if (verrechnung !== SOFORT) return `der Ersatz kennt nur proration_behavior=${SOFORT}`;
  const inPeriode = zeitpunkt >= posten.current_period_start && zeitpunkt < posten.current_period_end;
  return inPeriode ? null : "proration_date liegt nicht in der laufenden Periode";
}

function hindernisFuerAuftrag(form) {
  const unbekannt = [...form.keys()].find((name) => !ERLAUBT.has(name));
  if (unbekannt) return `der Ersatz kennt das Feld ${unbekannt} am Tarifwechsel nicht`;
  return form.get(ZAHLUNGSWEISE) === NUR_BEI_ZAHLUNG ? null : `der Ersatz kennt nur ${ZAHLUNGSWEISE}=${NUR_BEI_ZAHLUNG}`;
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

function wechselrechnung(abo, { posten, zeitpunkt, vorgabe: { total, amount_due } }, { id, ...angaben }) {
  const { current_period_start: beginn, current_period_end: ende } = posten;
  const gutschrift = Math.round((nettoVon([posten]) * (ende - zeitpunkt)) / (ende - beginn));
  const zeilen = [-gutschrift, total + gutschrift].map((betrag) => teilbetrag(betrag, { abo, posten, zeitpunkt }));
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
    const [postenId, preis, verrechnung, zeitpunkt] = [felder.posten, felder.preis, felder.verrechnung, felder.zeitpunkt].map((name) => form.get(name));
    const wechsel = { preis, verrechnung, zeitpunkt: Number(zeitpunkt), posten: abo.items.data.find(({ id }) => id === postenId), vorgabe: vorgaben.get(abo.id) };
    return { wechsel, hindernis: hindernisFuerWechsel(wechsel) };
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
      return antworteJson(antwort, HTTP_OK, wechselrechnung(abo, wechsel, { id: kennung("upcoming_in"), status: "draft", created: wechsel.zeitpunkt }));
    },
    wechsle(abo, form) {
      const { wechsel, hindernis: amWechsel } = wechselAus(abo, form, WECHSEL_FELDER);
      const unzulaessig = hindernisFuerAuftrag(form) ?? amWechsel;
      if (unzulaessig) return { hindernis: unzulaessig };
      if (!aufGebaut(rechnungen) || !zahlungen.platzFrei()) return { voll: "zu viele Rechnungen" };
      const hindernis = verwirfWartenden(abo);
      if (hindernis) return { hindernis };
      const rechnung = wechselrechnung(abo, wechsel, { id: kennung("in"), status: "open", billing_reason: "subscription_update" });
      const posten = abo.items.data.map((eintrag) => (eintrag === wechsel.posten ? { ...eintrag, price: preisZu(wechsel.preis) } : eintrag));
      rechnungen.set(rechnung.id, rechnung);
      abos.set(abo.id, { ...abo, latest_invoice: rechnung.id, pending_update: { expires_at: jetztS() + WARTET_HOECHSTENS_S, subscription_items: posten } });
      zahlungen.zieheEin(rechnung, { ausgang: wechsel.vorgabe.zahlung, zahlungsmittel: abo.default_payment_method });
      return { danach: abos.get(abo.id) };
    },
  };
}
