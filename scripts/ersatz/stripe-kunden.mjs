import { antworteJson, HTTP_OK } from "./hilfe.mjs";
import { aufGebaut, fehltBeiStripe, kennung, stempel, unterfelder, vollBeiStripe } from "./stripe-bestand.mjs";

export function erzeugeKunden() {
  const kunden = new Map();
  const neuerKunde = (angaben) => {
    const kunde = { id: kennung("cus"), object: "customer", ...stempel(), ...angaben };
    kunden.set(kunde.id, kunde);
    return kunde;
  };

  return {
    platzFrei: () => Boolean(aufGebaut(kunden)),
    neuerKunde,
    emailVon: (id) => kunden.get(id)?.email ?? null,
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
