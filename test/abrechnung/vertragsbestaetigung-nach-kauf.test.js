import assert from "node:assert/strict";
import { after, test } from "node:test";

import { mandantVon } from "../gemeinsam/abo-kunde-am-nachbau.js";
import { stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { starterBestand } from "../gemeinsam/stripe-bestand.js";
import { ANGENOMMEN, ERNEUT_ZUSTELLEN, VERTRAG, speichernDesAbos, starteMailAblauf, starterAbo } from "./kundenmail-ablauf.js";

const { betreffeAn, gesperrterKunde, kauft, mailsAn, sql, stelleZu, stripeEreignis } = await starteMailAblauf({ after });

test("Nach dem Kauf von Starter bekommt der Kunde genau eine Vertragsbestätigung mit Tarif, Datum und dem Preis, den Stripe nennt", async () => {
  await kauft("neu", starterAbo("neu"));

  assert.deepEqual(await betreffeAn("neu"), [VERTRAG]);
  const [{ text }] = await mailsAn("neu");
  const angaben = text.split("\n").filter((zeile) => /^(Tarif|Vertragsschluss|Preis|Enthalten):/.test(zeile));
  assert.deepEqual(angaben, ["Tarif: Hermes Starter", "Vertragsschluss: 01.01.2026", "Preis: 4,99 € im Monat", "Enthalten: 1 Rufnummer, 30 Gesprächsminuten im Monat"]);
});

for (const { fall, name, stoerung } of [
  { fall: "beim Vormerken der Mail", name: "vormerken", stoerung: { tabelle: "kundenmail", bei: "INSERT", wenn: `NEW.tenant_id = '${mandantVon("vormerken")}'` } },
  { fall: "beim Speichern des Abos", name: "speichern", stoerung: speichernDesAbos("speichern") },
]) {
  test(`Die Datenbank fällt nach dem Kauf ${fall} aus: Stripe soll erneut zustellen, danach hat der Kunde genau eine Vertragsbestätigung`, async (t) => {
    await gesperrterKunde(name, starterBestand(name, { abos: [starterAbo(name)] }));
    const meldung = stripeEreignis("customer.subscription.created", starterAbo(name));
    const ausfall = await stoereDatenbank(t, sql, stoerung);

    assert.deepEqual(await stelleZu(meldung), ERNEUT_ZUSTELLEN);
    await ausfall.beheben();
    assert.deepEqual(await stelleZu(meldung), ANGENOMMEN);
    assert.deepEqual(await betreffeAn(name), [VERTRAG]);
  });
}
