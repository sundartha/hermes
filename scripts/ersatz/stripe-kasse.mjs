import { randomBytes } from "node:crypto";

import { antworteJson, HTTP_OK } from "./hilfe.mjs";
import { aufGebaut, fehltBeiStripe, jetztS, kennung, KENNUNG_BYTES, lehneAb, stempel, unterfelder, vollBeiStripe } from "./stripe-bestand.mjs";

const EIGENE_SEITE = "elements";
const GUELTIG_S = 86_400;

function offeneKasse(form, roh) {
  const id = kennung("cs");
  return {
    id,
    object: "checkout.session",
    ...stempel(),
    automatic_tax: { enabled: false },
    client_secret: `${id}_secret_${randomBytes(KENNUNG_BYTES).toString("hex")}`,
    custom_fields: [],
    custom_text: {},
    customer: form.get("customer"),
    customer_details: null,
    expires_at: jetztS() + GUELTIG_S,
    metadata: unterfelder(roh, "metadata["),
    mode: form.get("mode") ?? "subscription",
    payment_method_types: ["card"],
    payment_status: "unpaid",
    return_url: form.get("return_url"),
    shipping_options: [],
    status: "open",
    subscription: null,
    ui_mode: EIGENE_SEITE,
    url: null,
  };
}

const kaeuferAngaben = ({ email, name = null, individual_name = null, address = null }) => ({ email, name, individual_name, address });

const uebernimmtAdresse = (anfrage) => new URLSearchParams(anfrage).get("customer_update[address]") === "auto";

export function erzeugeKasse({ sitzungen, kunden, aboPlatzFrei, legeAboAn, meldeKauf }) {
  const anfragen = new Map();
  const zahlenderKunde = (sitzung, { email, address }) => {
    if (!sitzung.customer) return kunden.neuerKunde({ email, address, metadata: {} }).id;
    if (address && uebernimmtAdresse(anfragen.get(sitzung.id))) kunden.setzeAdresse(sitzung.customer, address);
    return sitzung.customer;
  };

  return {
    oeffne(antwort, roh) {
      const form = new URLSearchParams(roh);
      if (form.get("ui_mode") !== EIGENE_SEITE) return lehneAb(antwort, `nur ui_mode=${EIGENE_SEITE}, eine Bezahlseite bei Stripe nutzt Hermes nicht`);
      if (!aufGebaut(sitzungen)) return vollBeiStripe(antwort, "zu viele Kassen");
      const sitzung = offeneKasse(form, roh);
      sitzungen.set(sitzung.id, sitzung);
      anfragen.set(sitzung.id, roh);
      return antworteJson(antwort, HTTP_OK, sitzung);
    },
    bezahle(antwort, { kasse, ...kaeufer }) {
      const { email, address, ...namen } = kaeuferAngaben(kaeufer);
      const sitzung = sitzungen.get(kasse);
      if (sitzung?.status !== "open") return lehneAb(antwort, "Kasse unbekannt oder nicht offen");
      if (!sitzung.customer && !email) return lehneAb(antwort, "email fehlt");
      if (!kunden.platzFrei() || !aboPlatzFrei()) return vollBeiStripe(antwort, "Speicher voll");
      const kundeId = zahlenderKunde(sitzung, { email, address });
      const abo = legeAboAn(kundeId, anfragen.get(kasse));
      anfragen.delete(kasse);
      Object.assign(sitzung, {
        customer: kundeId,
        customer_details: { email: email ?? kunden.emailVon(kundeId), ...namen, address },
        subscription: abo.id,
        status: "complete",
        payment_status: "paid",
      });
      meldeKauf(sitzung, abo);
      return antworteJson(antwort, HTTP_OK, sitzung);
    },
    vermerke(antwort, id, roh) {
      const sitzung = sitzungen.get(id);
      if (!sitzung) return fehltBeiStripe(antwort);
      const metadata = { ...sitzung.metadata, ...unterfelder(roh, "metadata[") };
      sitzung.metadata = Object.fromEntries(Object.entries(metadata).filter(([, wert]) => wert !== ""));
      return antworteJson(antwort, HTTP_OK, sitzung);
    },
    beende(antwort, id) {
      const sitzung = sitzungen.get(id);
      if (!sitzung) return lehneAb(antwort, "unbekannte Sitzung");
      if (sitzung.status !== "open") return lehneAb(antwort, "nur eine offene Kasse lässt sich schließen");
      sitzung.status = "expired";
      anfragen.delete(id);
      return antworteJson(antwort, HTTP_OK, sitzung);
    },
  };
}
