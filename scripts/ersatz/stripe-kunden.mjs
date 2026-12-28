import { antworteJson, HTTP_OK } from "./hilfe.mjs";
import { aufGebaut, fehltBeiStripe, kennung, stempel, unterfelder, vollBeiStripe } from "./stripe-bestand.mjs";

export function erzeugeKunden() {
  const kunden = new Map();
  const kundeNeu = ({ invoice_settings: rechnung, ...angaben }) => ({
    id: kennung("cus"),
    object: "customer",
    ...stempel(),
    invoice_settings: { default_payment_method: null, ...rechnung },
    ...angaben,
  });
  const neuerKunde = (angaben) => {
    const kunde = kundeNeu(angaben);
    kunden.set(kunde.id, kunde);
    return kunde;
  };

  return {
    speicher: kunden,
    kundeNeu,
    platzFrei: () => Boolean(aufGebaut(kunden)),
    neuerKunde,
    emailVon: (id) => kunden.get(id)?.email ?? null,
    setzeAdresse(id, address) {
      const kunde = kunden.get(id);
      if (kunde) kunde.address = address;
    },
    lege(antwort, roh) {
      if (!aufGebaut(kunden)) return vollBeiStripe(antwort, "zu viele Kunden");
      return antworteJson(antwort, HTTP_OK, neuerKunde({ metadata: unterfelder(roh, "metadata[") }));
    },
    aendere(antwort, id, roh) {
      const kunde = kunden.get(id);
      if (!kunde) return fehltBeiStripe(antwort);
      const email = new URLSearchParams(roh).get("email");
      if (email !== null) kunde.email = email;
      return antworteJson(antwort, HTTP_OK, kunde);
    },
  };
}
