import assert from "node:assert/strict";
import { after, test } from "node:test";

import { GEKUENDIGT, kopieVon, starterBestand } from "../gemeinsam/stripe-bestand.js";
import { KUENDIGUNG, starteMailAblauf, starterAbo } from "./kundenmail-ablauf.js";

const GRENZE = { timeout: 60_000 };
const MAILVERSAND = Object.freeze({ methode: "POST", pfad: "/v3/smtp/email" });

const { angemeldeterKunde, betreffeAn, nachbau, stripeMeldet, weiteresHermes } = await starteMailAblauf({ after });

test("Verschickt ein weiteres Hermes beim Start eine offene Kundenmail, gilt es erst als gestartet, wenn Brevo geantwortet hat, und der Kunde bekommt genau eine Mail", GRENZE, async (t) => {
  await angemeldeterKunde("startarbeit", starterBestand("startarbeit", { abos: [starterAbo("startarbeit")] }), kopieVon("startarbeit"));
  await stripeMeldet(starterAbo("startarbeit", GEKUENDIGT));
  const gehalten = await nachbau.bestelle({ ...MAILVERSAND, ausbleibt: true });

  let stand = "startet noch";
  const gestartet = weiteresHermes().then(() => {
    stand = "gestartet";
  });
  await nachbau.warteAufAnfragen(t, MAILVERSAND);
  await nachbau.status();
  const standOhneAntwort = stand;
  await nachbau.nimmZurueck(gehalten);
  await gestartet;

  assert.equal(standOhneAntwort, "startet noch", "Brevo hat noch nicht geantwortet, der Versand vom Start läuft also noch");
  assert.deepEqual(await betreffeAn("startarbeit"), [KUENDIGUNG]);
});
