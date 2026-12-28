import { ABRECHNUNGSART, AUSSTELLER, fehltBeiStripe, istGefuellt, jetztS, kennung, lehneAb, liste, nenntPreis, stempel, unterfelder, vollBeiStripe, WAEHRUNG, zeigeAufgeklappt } from "./stripe-bestand.mjs";
import { istTarifwechsel } from "./stripe-tarifwechsel.mjs";

const ABOS = "/v1/subscriptions";
const ALLE = "all";
export const BEENDET = "canceled";
const MERKMAL_VORSATZ = "metadata[";
const EXPAND = "expand[]";
const ZAHLUNGSMITTEL = "default_payment_method";
const KUENDIGUNGSFELDER = new Set(["cancel_at_period_end", "cancel_at", "proration_behavior"]);
const NUR_MERKMALE = "an einem beendeten Abo lassen sich nur Merkmale aendern";
export const OHNE_KUENDIGUNG = Object.freeze({ cancel_at_period_end: false, cancel_at: null, canceled_at: null });

const nenntPreisUndPeriode = (posten) => nenntPreis(posten) && Number.isInteger(posten.current_period_start) && Number.isInteger(posten.current_period_end);

export const istAboVollstaendig = ({ items }) => istGefuellt(items?.data, nenntPreisUndPeriode);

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

const passtZumStatus = (abo, status) => {
  if (status === ALLE) return true;
  return status ? abo.status === status : abo.status !== BEENDET;
};

function hindernisFuerKuendigung(abo, form, namen) {
  const unbekannt = namen.find((name) => !KUENDIGUNGSFELDER.has(name));
  if (unbekannt) return `der Ersatz kennt das Feld ${unbekannt} am Abo nicht`;
  if (abo.status === BEENDET) return NUR_MERKMALE;
  if (abo.schedule) return `das Abo wird vom Zeitplan ${abo.schedule} gesteuert`;
  if (form.has("cancel_at") && form.has("cancel_at_period_end")) return "cancel_at und cancel_at_period_end gehen nicht zusammen";
  return form.get("cancel_at") ? "der Ersatz kennt kein neues festes Enddatum" : null;
}

function kuendigungNach(abo, form) {
  const zumEnde = form.get("cancel_at_period_end");
  const [{ current_period_end: periodenende }] = abo.items.data;
  if (zumEnde === "true") return { cancel_at_period_end: true, cancel_at: periodenende, canceled_at: jetztS() };
  const hebtAuf = form.has("cancel_at") || (zumEnde === "false" && abo.cancel_at_period_end);
  return hebtAuf ? OHNE_KUENDIGUNG : {};
}

function merkmaleNach(abo, roh) {
  const merkmale = Object.entries({ ...abo.metadata, ...unterfelder(roh, MERKMAL_VORSATZ) });
  return Object.fromEntries(merkmale.filter(([, wert]) => wert !== ""));
}

const mitLetzterAenderung = (abo) => (abo.cancel_at_period_end && abo.status !== BEENDET ? { ...abo, canceled_at: jetztS() } : abo);

function hindernisFuerMittel(abo, mittel) {
  if (abo.status === BEENDET) return NUR_MERKMALE;
  return mittel?.customer === abo.customer ? null : "das Zahlungsmittel gehoert nicht zum Kunden des Abos";
}

function aenderungOhneTarif(abo, { form, roh, zahlungsmittel }) {
  const mittel = form.get(ZAHLUNGSMITTEL) ?? abo.default_payment_method;
  const namen = [...form.keys()].filter((name) => name !== EXPAND && name !== ZAHLUNGSMITTEL && !name.startsWith(MERKMAL_VORSATZ));
  const hindernis = (form.has(ZAHLUNGSMITTEL) && hindernisFuerMittel(abo, zahlungsmittel.get(mittel))) || (namen.length > 0 && hindernisFuerKuendigung(abo, form, namen));
  return hindernis ? { hindernis } : { danach: { ...abo, ...kuendigungNach(abo, form), default_payment_method: mittel, metadata: merkmaleNach(abo, roh) } };
}

export function erzeugeAbos({ abos, verweise, wechsleTarif }) {
  const tarifwechsel = (abo, form) => (abo.status === BEENDET ? { hindernis: "ein beendetes Abo wechselt den Tarif nicht" } : wechsleTarif(abo, form));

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
    aendere(antwort, id, roh) {
      const abo = abos.get(id);
      if (!abo) return fehltBeiStripe(antwort);
      const form = new URLSearchParams(roh);
      const { hindernis, voll, danach } = istTarifwechsel(form) ? tarifwechsel(abo, form) : aenderungOhneTarif(abo, { form, roh, zahlungsmittel: verweise.default_payment_method });
      if (hindernis) return lehneAb(antwort, hindernis);
      if (voll) return vollBeiStripe(antwort, voll);
      const geaendert = mitLetzterAenderung(danach);
      abos.set(id, geaendert);
      return zeigeAufgeklappt(antwort, { verweise, abfrage: form, objekt: geaendert });
    },
  };
}
