import assert from "node:assert/strict";
import test from "node:test";

import { legeVieleAn, starteErsatz, ZUGANGS_KOPF } from "./ersatz-starten.js";

const ZEITGRENZE_MS = 180_000;
const HTTP_OK = 200;
const JE_SUCHE = 50;
const SUCHEN = 6000;
const SUCHE_PFAD = `/v2/available_phone_numbers?filter[country_code]=US&filter[limit]=${JE_SUCHE}`;
const US_NUMMER = /^\+1[2-9]\d{2}[2-9]\d{6}$/;

async function sucheFreie(ersatz) {
  const antwort = await ersatz.hole(SUCHE_PFAD, { headers: ZUGANGS_KOPF });
  const text = await antwort.text();
  assert.equal(antwort.status, HTTP_OK, text);
  return JSON.parse(text).data.map((eintrag) => eintrag.phone_number);
}

test("Ersatz-Server: 6.000 Suchen bieten 300.000 verschiedene, gültige US-Nummern an", { timeout: ZEITGRENZE_MS }, async (t) => {
  const ersatz = await starteErsatz(t);
  const angeboten = [];
  await legeVieleAn(SUCHEN, async () => angeboten.push(...(await sucheFreie(ersatz))));
  assert.equal(angeboten.length, SUCHEN * JE_SUCHE, "jede Suche bietet so viele Nummern an wie verlangt");
  assert.deepEqual(angeboten.filter((nummer) => !US_NUMMER.test(nummer)), [], "jede Nummer hat die Form einer US-Nummer");
  assert.equal(new Set(angeboten).size, angeboten.length, "keine Nummer wird zweimal angeboten");
});

test("Ersatz-Server: ein später gestarteter bietet andere Nummern an als der vorige", { timeout: ZEITGRENZE_MS }, async (t) => {
  const voriger = await starteErsatz(t);
  const vorher = new Set(await sucheFreie(voriger));
  await voriger.stoppe();
  const nachher = await sucheFreie(await starteErsatz(t));
  assert.deepEqual(nachher.filter((nummer) => vorher.has(nummer)), []);
});
