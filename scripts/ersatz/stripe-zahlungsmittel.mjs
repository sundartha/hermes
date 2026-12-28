import { antworteJson, HTTP_OK } from "./hilfe.mjs";
import { aufGebaut, fehltBeiStripe, kennung, lehneAb, stempel, vollBeiStripe } from "./stripe-bestand.mjs";

const WARTET = "requires_payment_method";
const DASHBOARD_ARTEN = "automatic_payment_methods[enabled]";
const ANLEGE_FELDER = new Set(["customer", "usage", DASHBOARD_ARTEN]);
const EINGABE_FELDER = new Set(["payment_method"]);

export const zahlungsmittelNeu = (angaben) => ({ id: kennung("pm"), object: "payment_method", ...stempel(), billing_details: {}, type: "card", ...angaben });

const einrichtungNeu = ({ id = kennung("seti"), ...angaben }) => ({
  id,
  object: "setup_intent",
  ...stempel(),
  automatic_payment_methods: null,
  client_secret: `${id}_${kennung("secret")}`,
  customer: null,
  payment_method: null,
  payment_method_types: ["card"],
  status: WARTET,
  usage: "off_session",
  ...angaben,
});

function hindernisImFeld(form, bekannte) {
  const unbekannt = [...form.keys()].find((name) => !bekannte.has(name));
  return unbekannt ? `der Ersatz kennt das Feld ${unbekannt} an der Einrichtung nicht` : null;
}

function hindernisFuerEingabe(einrichtung, mittel) {
  if (einrichtung.status !== WARTET) return `eine Einrichtung mit Status ${einrichtung.status} nimmt kein Zahlungsmittel an`;
  if (!mittel) return "das Zahlungsmittel gibt es nicht";
  return mittel.customer && mittel.customer !== einrichtung.customer ? "das Zahlungsmittel gehoert einem anderen Kunden" : null;
}

export function erzeugeEinrichtungen({ kunden, zahlungsmittel }) {
  const einrichtungen = new Map();

  return {
    bestand: { speicher: einrichtungen, neu: einrichtungNeu },
    legeAn(antwort, roh) {
      const form = new URLSearchParams(roh);
      const customer = form.get("customer");
      const hindernis = hindernisImFeld(form, ANLEGE_FELDER) ?? (kunden.has(customer) ? null : "den Kunden gibt es nicht");
      if (hindernis) return lehneAb(antwort, hindernis);
      if (!aufGebaut(einrichtungen)) return vollBeiStripe(antwort, "zu viele Einrichtungen");
      const einrichtung = einrichtungNeu({
        customer,
        usage: form.get("usage") ?? "off_session",
        automatic_payment_methods: { enabled: form.get(DASHBOARD_ARTEN) === "true" },
      });
      einrichtungen.set(einrichtung.id, einrichtung);
      return antworteJson(antwort, HTTP_OK, einrichtung);
    },
    gibEin(antwort, id, roh) {
      const einrichtung = einrichtungen.get(id);
      if (!einrichtung) return fehltBeiStripe(antwort);
      const form = new URLSearchParams(roh);
      const mittel = zahlungsmittel.get(form.get("payment_method"));
      const hindernis = hindernisImFeld(form, EINGABE_FELDER) ?? hindernisFuerEingabe(einrichtung, mittel);
      if (hindernis) return lehneAb(antwort, hindernis);
      const gelungen = { ...einrichtung, status: "succeeded", payment_method: mittel.id };
      zahlungsmittel.set(mittel.id, { ...mittel, customer: einrichtung.customer });
      einrichtungen.set(id, gelungen);
      return antworteJson(antwort, HTTP_OK, gelungen);
    },
  };
}
