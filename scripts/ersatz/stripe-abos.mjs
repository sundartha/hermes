import { fehltBeiStripe, jetztS, kennung, liste, stempel, WAEHRUNG, zeigeAufgeklappt } from "./stripe-bestand.mjs";

const ABOS = "/v1/subscriptions";
const ALLE = "all";
const BEENDET = "canceled";
const ABRECHNUNGSART = Object.freeze({ type: "flexible" });
const AUSSTELLER = Object.freeze({ issuer: { type: "self" } });

const istGefuellt = (eintraege, passt) => Array.isArray(eintraege) && eintraege.length > 0 && eintraege.every(passt);
const nenntPreis = (posten) => typeof posten?.price === "string";
const nenntPreisUndPeriode = (posten) => nenntPreis(posten) && Number.isInteger(posten.current_period_start) && Number.isInteger(posten.current_period_end);

export const istAboVollstaendig = ({ items }) => istGefuellt(items?.data, nenntPreisUndPeriode);
export const istZeitplanVollstaendig = ({ phases }) => istGefuellt(phases, (phase) => istGefuellt(phase?.items, nenntPreis));

export function aboNeu({ id = kennung("sub"), items, ...angaben }) {
  const beginn = items.data[0].current_period_start;
  const posten = items.data.map((eintrag) => ({
    id: kennung("si"),
    object: "subscription_item",
    created: jetztS(),
    discounts: [],
    metadata: {},
    quantity: 1,
    subscription: id,
    ...eintrag,
  }));
  return {
    id,
    object: "subscription",
    ...stempel(),
    automatic_tax: { enabled: false },
    billing_cycle_anchor: beginn,
    billing_mode: ABRECHNUNGSART,
    billing_schedules: [],
    cancel_at: null,
    cancel_at_period_end: false,
    canceled_at: null,
    collection_method: "charge_automatically",
    currency: WAEHRUNG,
    default_payment_method: null,
    discounts: [],
    invoice_settings: AUSSTELLER,
    items: liste(`/v1/subscription_items?subscription=${id}`, posten),
    latest_invoice: null,
    metadata: {},
    pending_update: null,
    schedule: null,
    start_date: beginn,
    status: "active",
    ...angaben,
  };
}

const phaseNeu = ({ items, ...angaben }) => ({
  add_invoice_items: [],
  currency: WAEHRUNG,
  discounts: [],
  proration_behavior: "none",
  ...angaben,
  items: items.map((posten) => ({ discounts: [], quantity: 1, ...posten })),
});

export const zeitplanNeu = ({ phases, ...angaben }) => ({
  object: "subscription_schedule",
  ...stempel(),
  billing_mode: ABRECHNUNGSART,
  default_settings: { billing_cycle_anchor: "automatic", invoice_settings: AUSSTELLER },
  end_behavior: "release",
  status: "active",
  ...angaben,
  phases: phases.map(phaseNeu),
});

const passtZumStatus = (abo, status) => {
  if (status === ALLE) return true;
  return status ? abo.status === status : abo.status !== BEENDET;
};

export function erzeugeAbos({ abos, verweise }) {
  return {
    liste(antwort, abfrage) {
      const kundeId = abfrage.get("customer");
      const treffer = [...abos.values()].filter((abo) => (!kundeId || abo.customer === kundeId) && passtZumStatus(abo, abfrage.get("status")));
      return zeigeAufgeklappt(antwort, { verweise, abfrage, objekt: liste(ABOS, treffer) });
    },
    zeige(antwort, id, abfrage) {
      const abo = abos.get(id);
      return abo ? zeigeAufgeklappt(antwort, { verweise, abfrage, objekt: abo }) : fehltBeiStripe(antwort);
    },
  };
}
