import { randomBytes } from "node:crypto";

import { antworteJson, HTTP_OK } from "./hilfe.mjs";
import { aufGebaut, fehltBeiStripe, KENNUNG_BYTES, lehneAb, unterfelder, vollBeiStripe } from "./stripe-bestand.mjs";

export const EIGENE_SEITE = "elements";

const offeneKasse = (sitzung, roh) => ({
  ...sitzung,
  ui_mode: EIGENE_SEITE,
  url: null,
  return_url: new URLSearchParams(roh).get("return_url"),
  client_secret: `${sitzung.id}_secret_${randomBytes(KENNUNG_BYTES).toString("hex")}`,
  customer_details: null,
  subscription: null,
  metadata: unterfelder(roh, "metadata["),
  status: "open",
  payment_status: "unpaid",
});

export function erzeugeKasse({ sitzungen, kunden, sitzungNeu, aboPlatzFrei, legeAboAn, meldeKauf }) {
  const anfragen = new Map();

  return {
    oeffne(antwort, roh) {
      if (!aufGebaut(sitzungen)) return vollBeiStripe(antwort, "zu viele Kassen");
      const form = new URLSearchParams(roh);
      const sitzung = offeneKasse(sitzungNeu(form.get("customer"), form.get("mode")), roh);
      sitzungen.set(sitzung.id, sitzung);
      anfragen.set(sitzung.id, roh);
      return antworteJson(antwort, HTTP_OK, sitzung);
    },
    bezahle(antwort, { kasse, email, name }) {
      const sitzung = sitzungen.get(kasse);
      if (sitzung?.status !== "open") return lehneAb(antwort, "Kasse unbekannt oder nicht offen");
      if (!sitzung.customer && !email) return lehneAb(antwort, "email fehlt");
      if (!kunden.platzFrei() || !aboPlatzFrei()) return vollBeiStripe(antwort, "Speicher voll");
      const kundeId = sitzung.customer ?? kunden.neuerKunde({ email, metadata: {} }).id;
      const abo = legeAboAn(kundeId, anfragen.get(kasse));
      anfragen.delete(kasse);
      Object.assign(sitzung, {
        customer: kundeId,
        customer_details: { email: email ?? kunden.emailVon(kundeId), name: name ?? null },
        subscription: abo.id,
        status: "complete",
        payment_status: "paid",
      });
      return meldeKauf(antwort, sitzung);
    },
    vermerke(antwort, id, roh) {
      const sitzung = sitzungen.get(id);
      if (!sitzung) return fehltBeiStripe(antwort);
      const metadata = { ...sitzung.metadata, ...unterfelder(roh, "metadata[") };
      sitzung.metadata = Object.fromEntries(Object.entries(metadata).filter(([, wert]) => wert !== ""));
      return antworteJson(antwort, HTTP_OK, sitzung);
    },
    verwerfe: (id) => anfragen.delete(id),
  };
}
