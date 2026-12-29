import assert from "node:assert/strict";
import { after, test } from "node:test";

import { mailadresseVon, mandantVon } from "../gemeinsam/abo-kunde-am-nachbau.js";
import { stoereDatenbank } from "../gemeinsam/datenbank-stoerung.js";
import { aboVon } from "../gemeinsam/stripe-bestand.js";
import { fuehrtAuf, mitTarif, ZIEL } from "../helpers/rueckkehr-ziel.js";
import { FEHLER_VON_STRIPE, starteBezahlseite } from "./bezahlseite-ablauf.js";
import { KEINE_ABOS } from "./kauf-ohne-anmeldung-ablauf.js";

const { aboLautHermes, kehrtZurueck, kundeOhneAbo, nachbau, offeneKasse, sql } = await starteBezahlseite({ after });

const NOCH_KEIN_ABO = Object.freeze({ planSlug: null, zustand: null });

function landetAuf({ status, ziel }, erwartet, grund) {
  assert.equal(status, 302, grund);
  fuehrtAuf(ziel, mitTarif(erwartet, "starter"), grund);
}

async function hatBezahlt(name) {
  const kunde = await kundeOhneAbo(name);
  const { kasse } = await offeneKasse(kunde);
  await nachbau.bezahleKasse({ kasse, email: mailadresseVon(name) });
  return { kunde, kasse };
}

async function kehrtOhneSichtbaresAboZurueck({ kunde, kasse }) {
  const ohneAbos = await nachbau.bestelle({ ...KEINE_ABOS, anzahl: "alle" });
  const antwort = await kehrtZurueck(kunde, kasse);
  await nachbau.nimmZurueck(ohneAbos);
  return antwort;
}

test("Bei Stripe laufen zwei Abos eines angemeldeten Kunden: Die Rückkehr fordert ihn nicht zu einem weiteren Kauf auf, und Hermes legt sich auf keines fest", async () => {
  const { kunde, kasse } = await hatBezahlt("zwei_abos");
  await nachbau.legeStripeBestandAn({ abos: [aboVon("zwei_abos")] });

  landetAuf(await kehrtZurueck(kunde, kasse), ZIEL.GLEICH, "zwei Abos laufen");
  assert.deepEqual(await aboLautHermes(kunde), NOCH_KEIN_ABO);
});

test("Hermes kann das bezahlte Abo nicht speichern: Der Kunde wird vertröstet, statt neu kaufen zu sollen, und nach der Störung sieht er den Erfolg", async (t) => {
  const { kunde, kasse } = await hatBezahlt("nicht_speicherbar");
  const stoerung = await stoereDatenbank(t, sql, { tabelle: "tenant", bei: "UPDATE", wenn: `NEW.id = '${mandantVon("nicht_speicherbar")}'` });

  landetAuf(await kehrtZurueck(kunde, kasse), ZIEL.GLEICH, "die Datenbank nimmt nichts an");

  await stoerung.beheben();
  landetAuf(await kehrtZurueck(kunde, kasse), ZIEL.FERTIG, "nach der Störung");
});

test("Der Kunde hat den Kauf abgeschlossen, aber Stripe zeigt sein Abo noch nicht: Er wird vertröstet, statt neu kaufen zu sollen", async () => {
  landetAuf(await kehrtOhneSichtbaresAboZurueck(await hatBezahlt("abo_noch_nicht_da")), ZIEL.GLEICH, "der Kauf ist abgeschlossen");
});

test("Stripe zeigt kein Abo und auch die Kasse nicht: Der Kunde wird vertröstet, weil er bezahlt haben könnte", async () => {
  const gekauft = await hatBezahlt("kasse_nicht_lesbar");
  await nachbau.bestelle({ methode: "GET", pfad: `/v1/checkout/sessions/${gekauft.kasse}`, ...FEHLER_VON_STRIPE });

  landetAuf(await kehrtOhneSichtbaresAboZurueck(gekauft), ZIEL.GLEICH, "ob der Kauf abgeschlossen ist, ist unbekannt");
});

test("Der Kunde kehrt zurück, ohne bezahlt zu haben: Er erfährt, dass der Kauf fehlschlug", async () => {
  const kunde = await kundeOhneAbo("nicht_bezahlt");
  const { kasse } = await offeneKasse(kunde);

  landetAuf(await kehrtZurueck(kunde, kasse), ZIEL.FEHLGESCHLAGEN, "die Kasse ist noch offen");
});

test("Stripe kennt die Kasse aus der Rückkehr-Adresse nicht: Der Kunde erfährt, dass der Kauf fehlschlug", async () => {
  landetAuf(await kehrtZurueck(await kundeOhneAbo("unbekannte_kasse"), "cs_unbekannt"), ZIEL.FEHLGESCHLAGEN, "diese Kasse gibt es nicht");
});

test("Ein Kunde ohne Abo ruft die Rückkehr mit dem abgeschlossenen Kauf eines anderen auf: Er gilt nicht als seiner, und Hermes trägt ihm kein Abo ein", async () => {
  const { kasse } = await hatBezahlt("anderer_kaeufer");
  const kunde = await kundeOhneAbo("kein_kaeufer");

  landetAuf(await kehrtZurueck(kunde, kasse), ZIEL.FEHLGESCHLAGEN, "der Kauf gehört einem anderen");
  assert.deepEqual(await aboLautHermes(kunde), NOCH_KEIN_ABO);
});
