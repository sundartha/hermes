import assert from "node:assert/strict";

import { mandantVon, starteHermesMitNachbau } from "../gemeinsam/abo-kunde-am-nachbau.js";
import { PRO, STARTER, aboVon, postenZu, starterBestand } from "../gemeinsam/stripe-bestand.js";

export const VERTRAG = "Deine Bestellbestätigung für Hermes";
export const KUENDIGUNG = "Bestätigung deiner Kündigung";
export const RUECKNAHME = "Deine Kündigung ist zurückgenommen";
export const ANGENOMMEN = Object.freeze({ status: 200 });
export const ERNEUT_ZUSTELLEN = Object.freeze({ status: 503 });

export const deutschesAbo = (preis) => (name, felder) => aboVon(name, { metadata: { sprache: "de" }, items: postenZu(preis), ...felder });
export const starterAbo = deutschesAbo(STARTER);
export const proAbo = deutschesAbo(PRO);

export const speichernDesAbos = (name) => ({
  tabelle: "tenant",
  bei: "UPDATE",
  wenn: `NEW.id = '${mandantVon(name)}' AND (NEW.stripe_subscription_id, NEW.stripe_cancel_at_period_end) IS DISTINCT FROM (OLD.stripe_subscription_id, OLD.stripe_cancel_at_period_end)`,
});

export const zeileMit = ({ text }, anfang) => text.split("\n").filter((zeile) => zeile.startsWith(`${anfang}:`));

export async function starteMailAblauf(t, einstellungen) {
  const hermes = await starteHermesMitNachbau(t, einstellungen);
  const { nachbau, gesperrterKunde, mailsAn, stelleZu, stripeEreignis } = hermes;

  const betreffeAn = async (name) => (await mailsAn(name)).map(({ betreff }) => betreff);

  async function stripeMeldet(abo, { art = "updated", mal = 1 } = {}) {
    await nachbau.legeStripeBestandAn({ abos: [abo] });
    for (let i = 0; i < mal; i += 1) {
      assert.deepEqual(await stelleZu(stripeEreignis(`customer.subscription.${art}`, abo)), ANGENOMMEN, `Hermes nimmt die Stripe-Meldung ${art} zu ${abo.id} an`);
    }
  }

  async function kauft(name, abo) {
    await gesperrterKunde(name, starterBestand(name, { abos: [abo] }));
    await stripeMeldet(abo, { art: "created" });
  }

  return { ...hermes, betreffeAn, kauft, stripeMeldet };
}
