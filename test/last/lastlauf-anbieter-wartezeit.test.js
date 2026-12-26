import assert from "node:assert/strict";
import { test } from "node:test";

import { laufe, NORMALE_KUNDEN } from "./grenzen-welt.js";

const BUDGETS = Object.freeze({
  route_app_login: 1500,
  route_abo: null,
  route_kontostand: 1000,
  route_place_call: 4680,
  route_anruf_status: 500,
  route_anruf_ereignis: null,
  route_rueckfrage: null,
  route_anruf_ergebnis: 500,
  route_eingehend: null,
  route_anrufliste: null,
  route_app: 1000,
  route_abrechnung: null,
  route_einstellungen: null,
});

const laufMitPlaceCall = (t, waehlenMs) => laufe(t, { art: "kurz", faelle: Object.fromEntries(NORMALE_KUNDEN.map((kunde) => [kunde, { waehlenMs }])) });

test("Lastlauf: nur place_call und Login bekommen die nachgespielte Wartezeit auf die Anbieter auf ihr Budget, alle anderen Budgets bleiben", async (t) => {
  const { ergebnis } = await laufMitPlaceCall(t, 1);
  assert.deepEqual(Object.fromEntries(ergebnis.routen.map(({ name, budgetMs }) => [name, budgetMs])), BUDGETS);
});

for (const [waehlenMs, gruende] of [
  [4680, []],
  [4681, ["route_ueber_budget:route_place_call"]],
]) {
  test(`Lastlauf: braucht place_call samt Wartezeit auf die Anbieter ${waehlenMs} ms, ist der Lauf ${gruende.length === 0 ? "gruen" : "rot"}`, async (t) => {
    const { ergebnis, urteil } = await laufMitPlaceCall(t, waehlenMs);
    assert.equal(ergebnis.routen.find(({ name }) => name === "route_place_call").istMs, waehlenMs, "das Ergebnis nennt den vollen Messwert");
    assert.deepEqual(urteil, { gruen: gruende.length === 0, gruende });
  });
}
