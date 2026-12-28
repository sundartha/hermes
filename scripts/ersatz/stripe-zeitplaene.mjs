import { antworteJson, HTTP_OK } from "./hilfe.mjs";
import { BEENDET, OHNE_KUENDIGUNG } from "./stripe-abos.mjs";
import { ABRECHNUNGSART, aufGebaut, AUSSTELLER, fehltBeiStripe, istGefuellt, jetztS, kennung, lehneAb, nenntPreis, stempel, vollBeiStripe, WAEHRUNG } from "./stripe-bestand.mjs";
import { zeitplanAenderungAus } from "./stripe-phasen.mjs";

const AUS_ABO = "from_subscription";
const OFFEN = new Set(["not_started", "active"]);

export const istZeitplanVollstaendig = ({ phases }) => istGefuellt(phases, (phase) => istGefuellt(phase?.items, nenntPreis));

const phaseNeu = ({ items, ...angaben }) => ({
  add_invoice_items: [],
  currency: WAEHRUNG,
  discounts: [],
  proration_behavior: "none",
  ...angaben,
  items: items.map((posten) => ({ discounts: [], quantity: 1, ...posten })),
});

export const phaseUm = (phasen, zeitpunkt) => phasen.find(({ start_date: beginn, end_date: ende }) => beginn <= zeitpunkt && zeitpunkt < ende);
export const zeitraumVon = (phase) => (phase ? { start_date: phase.start_date, end_date: phase.end_date } : null);

export const zeitplanNeu = ({ phases, ...angaben }) => ({
  object: "subscription_schedule",
  ...stempel(),
  billing_mode: ABRECHNUNGSART,
  current_phase: zeitraumVon(phaseUm(phases, jetztS())),
  default_settings: { billing_cycle_anchor: "automatic", invoice_settings: AUSSTELLER },
  end_behavior: "release",
  status: "active",
  ...angaben,
  phases: phases.map(phaseNeu),
});

function zeitplanAusAbo(abo) {
  const { id: subscription, customer, cancel_at: gekuendigtZum, automatic_tax, default_payment_method, items } = abo;
  const [{ current_period_start: beginn, current_period_end: periodenende }] = items.data;
  const posten = items.data.map(({ price, quantity }) => ({ price: price.id, quantity }));
  const phase = { start_date: beginn, end_date: gekuendigtZum ?? periodenende, automatic_tax, default_payment_method, items: posten };
  return zeitplanNeu({ id: kennung("sub_sched"), customer, subscription, current_phase: zeitraumVon(phase), phases: [phase] });
}

function hindernisFuerZeitplan(abo, form) {
  const weiteres = [...form.keys()].find((name) => name !== AUS_ABO);
  if (weiteres) return `neben ${AUS_ABO} geht kein weiteres Feld, bekommen: ${weiteres}`;
  if (abo.status === BEENDET) return "ein beendetes Abo bekommt keinen Zeitplan";
  return abo.schedule ? `am Abo haengt schon der Zeitplan ${abo.schedule}` : null;
}

export function erzeugeZeitplaene({ abos, zeitplaene }) {
  const loeseZeitplan = (zeitplan) => {
    const geloest = { ...zeitplan, status: "released", released_subscription: zeitplan.subscription, subscription: null, current_phase: null };
    const abo = abos.get(zeitplan.subscription);
    if (abo?.schedule === zeitplan.id) abos.set(abo.id, { ...abo, schedule: null });
    zeitplaene.set(zeitplan.id, geloest);
    return geloest;
  };

  const nurOffene = (antwort, id, weiter) => {
    const zeitplan = zeitplaene.get(id);
    if (!zeitplan) return fehltBeiStripe(antwort);
    if (!OFFEN.has(zeitplan.status)) return lehneAb(antwort, `ein Zeitplan mit Status ${zeitplan.status} laesst sich nicht mehr aendern oder loesen`);
    return weiter(zeitplan);
  };

  const setzePhasen = (antwort, zeitplan, roh) => {
    const { hindernis, phasen, angaben } = zeitplanAenderungAus(new URLSearchParams(roh), zeitplan);
    if (hindernis) return lehneAb(antwort, hindernis);
    const geaendert = { ...zeitplan, ...angaben, current_phase: zeitraumVon(phasen[0]), phases: phasen.map(phaseNeu) };
    const abo = abos.get(zeitplan.subscription);
    if (abo && phasen.length > 1) abos.set(abo.id, { ...abo, ...OHNE_KUENDIGUNG });
    zeitplaene.set(zeitplan.id, geaendert);
    return antworteJson(antwort, HTTP_OK, geaendert);
  };

  return {
    loeseZeitplan,
    legeAn(antwort, roh) {
      const form = new URLSearchParams(roh);
      const abo = abos.get(form.get(AUS_ABO));
      if (!abo) return fehltBeiStripe(antwort);
      const hindernis = hindernisFuerZeitplan(abo, form);
      if (hindernis) return lehneAb(antwort, hindernis);
      if (!aufGebaut(zeitplaene)) return vollBeiStripe(antwort, "zu viele Zeitplaene");
      const zeitplan = zeitplanAusAbo(abo);
      zeitplaene.set(zeitplan.id, zeitplan);
      abos.set(abo.id, { ...abo, schedule: zeitplan.id });
      return antworteJson(antwort, HTTP_OK, zeitplan);
    },
    aendere: (antwort, id, roh) => nurOffene(antwort, id, (zeitplan) => setzePhasen(antwort, zeitplan, roh)),
    loese: (antwort, id) => nurOffene(antwort, id, (zeitplan) => antworteJson(antwort, HTTP_OK, loeseZeitplan(zeitplan))),
  };
}
