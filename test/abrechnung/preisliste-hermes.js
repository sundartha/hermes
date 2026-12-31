import { starteBetterStackAttrappe } from "../gemeinsam/better-stack-attrappe.mjs";
import { starteNachbau } from "../gemeinsam/nachbau.js";
import { LEERE_PREISLISTE, leerePreisliste } from "../gemeinsam/preisliste-saat.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { anfragenNachDerPreisliste, DREI_ZEILEN, sendeGanz, telnyxNenntPreisliste } from "./preisliste-anbieter.js";

const HTTP_OK = 200;

function mitOffenenBestellungen(nachbau) {
  const offene = new Set();
  const nimmZurueck = async (id) => {
    if (offene.delete(id)) await nachbau.nimmZurueck(id);
  };
  return {
    ...nachbau,
    nimmZurueck,
    async bestelle(bestellung) {
      const id = await nachbau.bestelle(bestellung);
      offene.add(id);
      return id;
    },
    async nimmAlleZurueck() {
      for (const id of [...offene]) await nimmZurueck(id);
    },
  };
}

const PREISLISTE_PRUEFEN = "preisliste";

export async function starteHermesFuerPreislisten(kontext, { beimStart = sendeGanz(DREI_ZEILEN), env = {}, vorStart = LEERE_PREISLISTE } = {}) {
  const betterStack = await starteBetterStackAttrappe();
  kontext.after(() => betterStack.close());
  const nachbau = mitOffenenBestellungen(await starteNachbau(kontext));
  const telnyxBeimStart = await telnyxNenntPreisliste(kontext, nachbau, beimStart);
  const srv = await starteHermesAufTestdatenbank({ vorStart, env: { ...telnyxBeimStart.umgebung, BETTERSTACK_ALERT_URL: betterStack.url, ...env } });
  kontext.after(() => srv.stop());
  await srv.hintergrund.abwarten();
  await srv.hintergrund.anhalten();
  await srv.uhr.anhalten();

  async function laufNach(ms) {
    await srv.uhr.vorstellen(ms);
    await Promise.allSettled([srv.hintergrund.starte(PREISLISTE_PRUEFEN)]);
  }

  async function abJetzt(telnyx, bisherigeNachfragen) {
    const bisherigeMeldungen = betterStack.meldungen.length;
    return {
      srv,
      telnyx,
      laufNach,
      betterStackAntwortet: betterStack.antworteMit,
      meldungen: () => betterStack.meldungen.slice(bisherigeMeldungen),
      nachfragen: async () => (await anfragenNachDerPreisliste(nachbau)) - bisherigeNachfragen,
    };
  }

  async function geladen(t, sende) {
    betterStack.antworteMit(HTTP_OK);
    await nachbau.nimmAlleZurueck();
    await leerePreisliste(srv.sql);
    const telnyx = sende ? await telnyxNenntPreisliste(t, nachbau, sende) : null;
    const bisherigeNachfragen = await anfragenNachDerPreisliste(nachbau);
    await srv.hintergrund.starte(PREISLISTE_PRUEFEN);
    return abJetzt(telnyx, bisherigeNachfragen);
  }

  async function ohnePreise(t, sende) {
    await geladen(t, sendeGanz(DREI_ZEILEN));
    await nachbau.nimmAlleZurueck();
    await leerePreisliste(srv.sql);
    return abJetzt(await telnyxNenntPreisliste(t, nachbau, sende), await anfragenNachDerPreisliste(nachbau));
  }

  return { ...(await abJetzt(telnyxBeimStart, 0)), meldungen: () => betterStack.meldungen, geladen, ohnePreise };
}
