import assert from "node:assert/strict";
import { test } from "node:test";

import { fristSignal } from "../../src/utils/zeitquelle.ts";
import { offeneAnfragenBis, unfertigeAnfrage } from "../last/ersatz-starten.js";
import { halteBisZurFrist, starteNachbau } from "./nachbau.js";

const ZEITGRENZE = Object.freeze({ timeout: 60_000 });
const SUCHE = Object.freeze({ methode: "POST", pfad: "/search" });
const STATUSFRAGE_UND_EMAIL = 2;

const sucheMitFrist = (nachbau, fristMs) =>
  nachbau.hole(SUCHE.pfad, { method: "POST", body: "{}", signal: fristSignal(fristMs) }).then(
    ({ status }) => `Antwort ${status}`,
    ({ name }) => name,
  );

async function beginneEmail(nachbau) {
  unfertigeAnfrage(nachbau.url, { pfad: "/v3/smtp/email", kopf: { "Content-Length": "100" }, teile: ["{"] }).catch(() => "endet mit dem Nachbau");
  await offeneAnfragenBis(nachbau, STATUSFRAGE_UND_EMAIL);
}

test("halteBisZurFrist: ist nebenher noch eine E-Mail an Brevo unterwegs, gelingt der Test einer Frist von 10 Sekunden trotzdem", ZEITGRENZE, async (t) => {
  const nachbau = await starteNachbau(t);
  await beginneEmail(nachbau);
  const { antwort } = await halteBisZurFrist(t, nachbau, { weg: SUCHE, fristMs: 10_000, anfrage: () => sucheMitFrist(nachbau, 10_000) });
  assert.equal(antwort, "TimeoutError");
});

for (const [fall, nebenher] of [["ohne weitere offene Anfrage", () => undefined], ["während nebenher eine E-Mail an Brevo unterwegs ist", beginneEmail]]) {
  test(`halteBisZurFrist: bricht der Anrufer schon nach 9.998 statt 10.000 ms ab, scheitert der Test (${fall})`, ZEITGRENZE, async (t) => {
    const nachbau = await starteNachbau(t);
    await nebenher(nachbau);
    const zuFrueh = halteBisZurFrist(t, nachbau, { weg: SUCHE, fristMs: 10_000, anfrage: () => sucheMitFrist(nachbau, 9_998) });
    await assert.rejects(zuFrueh, { message: /wartet genau eine Anfrage/, actual: 0, expected: 1 });
  });
}
