import assert from "node:assert/strict";
import { after, test } from "node:test";

import { steuereTestUhr } from "../../src/utils/zeitquelle.ts";
import { PERIODE, PRO, aboVon, kopieVon, postenZu, starterBestand } from "../gemeinsam/stripe-bestand.js";
import { VERTRAG, proAbo, starteMailAblauf, starterAbo, zeileMit } from "./kundenmail-ablauf.js";

const JETZT_PRO = "Du hast jetzt Hermes Pro";
const JETZT_STARTER = "Du hast jetzt Hermes Starter";
const VIER_JAHRE_MS = 4 * 366 * 86_400_000;

const { angemeldeterKunde, betreffeAn, kauft, mailsAn, nachbau, stripeMeldet } = await starteMailAblauf({ after });

test("Stripe meldet den Wechsel von Starter zu Pro: der Kunde bekommt genau eine Mail mit altem und neuem Tarif, dem Preis, den Stripe nennt, und den neuen Minuten", async () => {
  await kauft("zu_pro", starterAbo("zu_pro"));
  await stripeMeldet(proAbo("zu_pro"));

  assert.deepEqual(await betreffeAn("zu_pro"), [VERTRAG, JETZT_PRO]);
  const { text } = (await mailsAn("zu_pro")).at(-1);
  const angaben = text.split("\n").filter((zeile) => /^(Bisher|Jetzt|Preis|Enthalten):/.test(zeile));
  assert.deepEqual(angaben, ["Bisher: Hermes Starter", "Jetzt: Hermes Pro", "Preis: 9,99 € im Monat", "Enthalten: 120 Gesprächsminuten im Monat"]);
});

test("Starter, Pro, Starter, Pro, jede Meldung kommt doppelt, die Mails gehen nach jedem Wechsel hinaus: je Wechsel genau eine Mail", async () => {
  await kauft("einzeln", starterAbo("einzeln"));
  await stripeMeldet(proAbo("einzeln"), { mal: 2 });
  assert.deepEqual(await betreffeAn("einzeln"), [VERTRAG, JETZT_PRO]);
  await stripeMeldet(starterAbo("einzeln"), { mal: 2 });
  assert.deepEqual(await betreffeAn("einzeln"), [VERTRAG, JETZT_PRO, JETZT_STARTER]);
  await stripeMeldet(proAbo("einzeln"), { mal: 2 });
  assert.deepEqual(await betreffeAn("einzeln"), [VERTRAG, JETZT_PRO, JETZT_STARTER, JETZT_PRO]);
});

test("Dieselben Wechsel, aber die Mails gehen erst am Ende hinaus: je Wechsel genau eine Mail, in der Reihenfolge der Wechsel", async () => {
  await kauft("gesammelt", starterAbo("gesammelt"));
  await stripeMeldet(proAbo("gesammelt"), { mal: 2 });
  await stripeMeldet(starterAbo("gesammelt"), { mal: 2 });
  await stripeMeldet(proAbo("gesammelt"), { mal: 2 });

  assert.deepEqual(await betreffeAn("gesammelt"), [VERTRAG, JETZT_PRO, JETZT_STARTER, JETZT_PRO]);
});

test("Der Kunde wechselt zu Pro, solange seine erste Zahlung offen ist: nach der Zahlung bekommt er nur die Vertragsbestätigung, und sie nennt Pro", async () => {
  await kauft("offen_gewechselt", starterAbo("offen_gewechselt", { status: "incomplete" }));
  await stripeMeldet(proAbo("offen_gewechselt", { status: "incomplete" }));
  assert.deepEqual(await betreffeAn("offen_gewechselt"), []);

  await stripeMeldet(proAbo("offen_gewechselt"));
  assert.deepEqual(await betreffeAn("offen_gewechselt"), [VERTRAG]);
  assert.deepEqual(zeileMit((await mailsAn("offen_gewechselt"))[0], "Tarif"), ["Tarif: Hermes Pro"]);
});

test("Die erste Zahlung war im Starter offen, bezahlt ist das Abo gleich im Pro: das ist kein Tarifwechsel, es kommt nur die Vertragsbestätigung", async () => {
  await kauft("gleich_pro", starterAbo("gleich_pro", { status: "incomplete" }));
  await stripeMeldet(proAbo("gleich_pro"));

  assert.deepEqual(await betreffeAn("gleich_pro"), [VERTRAG]);
});

test("Der Wechsel zu Pro ist noch nicht bezahlt: der Kunde bekommt keine Mail zum Tarifwechsel, nur die zum Zahlungsproblem", async () => {
  await kauft("unbezahlt", starterAbo("unbezahlt"));
  await stripeMeldet(proAbo("unbezahlt", { status: "past_due" }));

  assert.deepEqual(await betreffeAn("unbezahlt"), [VERTRAG, "Deine Zahlung hat nicht geklappt"]);
});

const BEENDET = Object.freeze({ status: "canceled", canceled_at: PERIODE.beginn + 3600, ended_at: PERIODE.beginn + 3600 });

test("Nach dem Ende des Starter-Abos kauft der Kunde Pro: das ist ein neuer Vertrag mit eigener Bestätigung, kein Tarifwechsel", async () => {
  await kauft("neu_nach_ende", starterAbo("neu_nach_ende"));
  await stripeMeldet(starterAbo("neu_nach_ende", BEENDET), { art: "deleted" });
  await stripeMeldet(proAbo("neu_nach_ende", { id: "sub_zweites_nach_ende" }), { art: "created" });

  assert.deepEqual(await betreffeAn("neu_nach_ende"), [VERTRAG, "Dein Abo ist beendet", VERTRAG]);
});

test("Hermes erfährt vom Ende des alten Abos erst mit dem Kauf des neuen: auch dann ist es ein neuer Vertrag, kein Tarifwechsel", async () => {
  await kauft("ende_verpasst", starterAbo("ende_verpasst"));
  await nachbau.legeStripeBestandAn({ abos: [starterAbo("ende_verpasst", BEENDET)] });
  await stripeMeldet(proAbo("ende_verpasst", { id: "sub_zweites_verpasst" }), { art: "created" });

  assert.deepEqual(await betreffeAn("ende_verpasst"), [VERTRAG, VERTRAG]);
});

for (const { fall, name, abo, kopie } of [
  { fall: "Stripe meldet denselben Tarif, den Hermes schon kennt", name: "ohne_wechsel", abo: aboVon("ohne_wechsel"), kopie: kopieVon("ohne_wechsel") },
  { fall: "Hermes kannte den bisherigen Tarif nicht", name: "tarif_unbekannt", abo: aboVon("tarif_unbekannt", { items: postenZu(PRO) }), kopie: kopieVon("tarif_unbekannt", { planSlug: null }) },
]) {
  test(`${fall}: auch zwei Meldungen lösen keine Mail aus`, async () => {
    await angemeldeterKunde(name, starterBestand(name, { abos: [abo] }), kopie);
    await stripeMeldet(abo, { mal: 2 });

    assert.deepEqual(await betreffeAn(name), []);
  });
}

test("Nach acht Jahren ist die erste Mail zum Tarifwechsel gelöscht, die späteren noch nicht: der nächste Wechsel bekommt trotzdem genau eine Mail", async () => {
  steuereTestUhr({ art: "anhalten" });
  await kauft("langjaehrig", starterAbo("langjaehrig"));
  await stripeMeldet(proAbo("langjaehrig"));
  await betreffeAn("langjaehrig");
  steuereTestUhr({ art: "vorstellen", ms: VIER_JAHRE_MS });
  await stripeMeldet(starterAbo("langjaehrig"));
  await stripeMeldet(proAbo("langjaehrig"));
  await betreffeAn("langjaehrig");
  steuereTestUhr({ art: "vorstellen", ms: VIER_JAHRE_MS });
  const vorher = await betreffeAn("langjaehrig");
  await stripeMeldet(starterAbo("langjaehrig"), { mal: 2 });

  assert.deepEqual(vorher, [VERTRAG, JETZT_PRO, JETZT_STARTER, JETZT_PRO]);
  assert.deepEqual(await betreffeAn("langjaehrig"), [...vorher, JETZT_STARTER]);
});
