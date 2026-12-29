import { beforeEach } from "node:test";

import { offeneArbeitAbwarten } from "../../src/utils/eingang.ts";
import { jetztMs, steuereTestUhr } from "../../src/utils/zeitquelle.ts";
import { FEHLER_VON_STRIPE } from "./bezahlseite-ablauf.js";

const MINUTE_MS = 60_000;

async function zeitVergeht(ms) {
  await offeneArbeitAbwarten();
  steuereTestUhr({ art: "vorstellen", ms });
}

export function offeneKundenAblauf(hermes) {
  const { nachbau } = hermes;
  const beginnMs = jetztMs();
  beforeEach(async () => {
    steuereTestUhr({ art: "anhalten" });
    await zeitVergeht(beginnMs - jetztMs());
  });

  return {
    zeitVergeht,

    async minutenVergehen(minuten, server = hermes) {
      for (let minute = 0; minute < minuten; minute += 1) {
        await zeitVergeht(MINUTE_MS);
        await server.reiheOffeneKundenEin();
        await server.arbeiteEingereihteAb();
      }
    },

    async faelltAus(t, weg, fehler = FEHLER_VON_STRIPE) {
      const bestellung = await nachbau.bestelle({ ...weg, ...fehler, anzahl: "alle" });
      let behoben = false;
      const beheben = async () => {
        if (behoben) return;
        behoben = true;
        await nachbau.nimmZurueck(bestellung);
      };
      t.after(beheben);
      return { beheben };
    },
  };
}
