import { antworteJson, HTTP_OK } from "./hilfe.mjs";
import { ABRECHNUNGSART, AUSSTELLER, fehltBeiStripe, istGefuellt, lehneAb, nenntPreis, stempel, WAEHRUNG } from "./stripe-bestand.mjs";

const LOESBAR = new Set(["not_started", "active"]);

export const istZeitplanVollstaendig = ({ phases }) => istGefuellt(phases, (phase) => istGefuellt(phase?.items, nenntPreis));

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

export function erzeugeZeitplaene({ abos, zeitplaene }) {
  return {
    loese(antwort, id) {
      const zeitplan = zeitplaene.get(id);
      if (!zeitplan) return fehltBeiStripe(antwort);
      if (!LOESBAR.has(zeitplan.status)) return lehneAb(antwort, `ein Zeitplan mit Status ${zeitplan.status} laesst sich nicht loesen`);
      const geloest = { ...zeitplan, status: "released", released_subscription: zeitplan.subscription, subscription: null };
      const abo = abos.get(zeitplan.subscription);
      if (abo?.schedule === id) abos.set(abo.id, { ...abo, schedule: null });
      zeitplaene.set(id, geloest);
      return antworteJson(antwort, HTTP_OK, geloest);
    },
  };
}
