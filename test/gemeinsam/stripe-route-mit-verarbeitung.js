import { runOffeneKundenLauf, verarbeiteKunde } from "../../src/billing/eingang.ts";
import { makeMemoryQueue } from "../../src/nummern/eingang.ts";
import { makeStripeWebhookRoute } from "../../src/billing/eingang.ts";
import { steuereTestUhr } from "../../src/utils/zeitquelle.ts";
import { stripeKundenWarteschlange } from "./stripe-kunden-warteschlange.js";

const MINUTE_MS = 60_000;

export function stripeRouteMitVerarbeitung(dienste) {
  const { reiheStripeKundeEin, arbeiteAb } = stripeKundenWarteschlange(makeMemoryQueue);
  const verarbeite = () => arbeiteAb((kunde) => verarbeiteKunde(dienste, kunde));
  const nimmAn = makeStripeWebhookRoute({ ...dienste, reiheStripeKundeEin });
  return {
    async route(req, res) {
      await nimmAn(req, res);
      await verarbeite();
    },
    async eineMinuteVergeht() {
      steuereTestUhr({ art: "vorstellen", ms: MINUTE_MS });
      await runOffeneKundenLauf({ stripeAbgleich: dienste.store.stripeAbgleich, reiheEin: reiheStripeKundeEin, alarm: async () => true });
      await verarbeite();
    },
  };
}
