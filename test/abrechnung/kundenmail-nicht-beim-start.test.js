import assert from "node:assert/strict";
import { after, test } from "node:test";

import { GEKUENDIGT, kopieVon, starterBestand } from "../gemeinsam/stripe-bestand.js";
import { KUENDIGUNG, starteMailAblauf, starterAbo } from "./kundenmail-ablauf.js";

const GRENZE = { timeout: 60_000 };
const MAILVERSAND = Object.freeze({ methode: "POST", pfad: "/v3/smtp/email" });

const { angemeldeterKunde, betreffeAn, nachbau, startetHermes, stripeMeldet } = await starteMailAblauf({ after });

test("Startet ein weiterer Server, während eine Kundenmail offen ist, verschickt er sie nicht beim Start; der nächste Minutenlauf verschickt sie genau einmal", GRENZE, async () => {
  await angemeldeterKunde("mail_offen", starterBestand("mail_offen", { abos: [starterAbo("mail_offen")] }), kopieVon("mail_offen"));
  await stripeMeldet(starterAbo("mail_offen", GEKUENDIGT));

  const weiterer = await startetHermes();
  assert.equal((await nachbau.anfragen(MAILVERSAND)).length, 0, "beim Start geht keine Mail an Brevo");

  await weiterer.versendeKundenmails();
  assert.equal((await nachbau.anfragen(MAILVERSAND)).length, 1, "der Minutenlauf schickt genau eine Mail an Brevo");
  assert.deepEqual(await betreffeAn("mail_offen"), [KUENDIGUNG]);
});
