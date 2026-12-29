import assert from "node:assert/strict";
import test from "node:test";

import { ERSATZ_ZUGANG_FALSCH } from "../gemeinsam/erfundene-geheimnisse.js";
import { sendeRuecknahme, starteNachbau } from "../gemeinsam/nachbau.js";
import { offeneAnfragenBis } from "./ersatz-starten.js";

const ZEITGRENZE = Object.freeze({ timeout: 60_000 });
const SUCHE = Object.freeze({ methode: "POST", pfad: "/search" });

async function sucheNach(nachbau, query, signal) {
  const antwort = await nachbau.hole("/search", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ query }), signal });
  await antwort.arrayBuffer();
  return antwort.status;
}

const suchbegriffe = (anfragen) => anfragen.map(({ inhalt }) => JSON.parse(inhalt).query);

test("Ersatz-Server: bleibt eine Antwort wie bestellt aus, steht die Anfrage trotzdem in der Mitschrift, und die naechste wird wie gewohnt beantwortet", ZEITGRENZE, async (t) => {
  const nachbau = await starteNachbau(t);
  await nachbau.bestelle({ ...SUCHE, ausbleibt: true });
  const abbruch = new AbortController();
  const ohneAntwort = assert.rejects(sucheNach(nachbau, "ohne Antwort", abbruch.signal), { name: "AbortError" }, "die erste Anfrage bekommt bis zu ihrem Abbruch keine Antwort");
  assert.deepEqual(suchbegriffe(await nachbau.warteAufAnfragen(t, SUCHE)), ["ohne Antwort"]);
  assert.equal(await sucheNach(nachbau, "mit Antwort"), 200);
  abbruch.abort();
  await ohneAntwort;
});

test("Ersatz-Server: nimmt der Test die ausbleibende Antwort zurueck, bekommt die wartende Anfrage die gewohnte Antwort und steht nur einmal in der Mitschrift", ZEITGRENZE, async (t) => {
  const nachbau = await starteNachbau(t);
  const bestellung = await nachbau.bestelle({ ...SUCHE, ausbleibt: true });
  const gehalten = sucheNach(nachbau, "Zahnarzt");
  await nachbau.warteAufAnfragen(t, SUCHE);
  await nachbau.nimmZurueck(bestellung);
  assert.equal(await gehalten, 200);
  assert.deepEqual(suchbegriffe(await nachbau.anfragen(SUCHE)), ["Zahnarzt"]);
});

test("Ersatz-Server: nach dem Zuruecknehmen bekommen wartende Anfragen in der Reihenfolge ihres Eingangs die naechste Bestellung, danach die gewohnte Antwort", ZEITGRENZE, async (t) => {
  const nachbau = await starteNachbau(t);
  const bestellung = await nachbau.bestelle({ ...SUCHE, ausbleibt: true, anzahl: "alle" });
  await nachbau.bestelle({ ...SUCHE, status: 503 });
  const erste = sucheNach(nachbau, "erste");
  await nachbau.warteAufAnfragen(t, SUCHE, 1);
  const zweite = sucheNach(nachbau, "zweite");
  await nachbau.warteAufAnfragen(t, SUCHE, 2);
  await nachbau.nimmZurueck(bestellung);
  assert.deepEqual([await erste, await zweite], [503, 200]);
});

test("Ersatz-Server: wird eine Bestellung fuer alle Anfragen zurueckgenommen, gilt sofort die naechste Bestellung", ZEITGRENZE, async (t) => {
  const nachbau = await starteNachbau(t);
  const bestellung = await nachbau.bestelle({ ...SUCHE, status: 503, anzahl: "alle" });
  await nachbau.bestelle({ ...SUCHE, status: 429 });
  assert.equal(await sucheNach(nachbau, "vorher"), 503);
  await nachbau.nimmZurueck(bestellung);
  assert.deepEqual([await sucheNach(nachbau, "nachher"), await sucheNach(nachbau, "danach")], [429, 200]);
});

test("Ersatz-Server: bricht der Anrufer eine wartende Anfrage ab, ist sie nicht mehr offen und verbraucht nach dem Zuruecknehmen keine Bestellung", ZEITGRENZE, async (t) => {
  const nachbau = await starteNachbau(t);
  const ruhe = (await nachbau.status()).offeneAnfragen;
  const bestellung = await nachbau.bestelle({ ...SUCHE, ausbleibt: true });
  await nachbau.bestelle({ ...SUCHE, status: 503 });
  const abbruch = new AbortController();
  const abgebrochen = assert.rejects(sucheNach(nachbau, "abgebrochen", abbruch.signal), { name: "AbortError" });
  await nachbau.warteAufAnfragen(t, SUCHE);
  await offeneAnfragenBis(nachbau, ruhe + 1);
  abbruch.abort();
  await abgebrochen;
  await offeneAnfragenBis(nachbau, ruhe);
  await nachbau.nimmZurueck(bestellung);
  assert.equal(await sucheNach(nachbau, "danach"), 503, "die naechste Bestellung ist noch da");
});

const gehaltene = async (nachbau) => (await nachbau.status()).gehalteneAnfragen;

for (const [fall, wirkt] of [["ohne wirkt", {}], ["mit wirkt sofort", { wirkt: "sofort" }], ["mit wirkt beim_zuruecknehmen", { wirkt: "beim_zuruecknehmen" }]]) {
  test(`Ersatz-Server: GET /status zaehlt eine Anfrage, deren Antwort ausbleibt (${fall}), als gehalten, bis der Anrufer sie abbricht`, ZEITGRENZE, async (t) => {
    const nachbau = await starteNachbau(t);
    const ruhe = (await nachbau.status()).offeneAnfragen;
    await nachbau.bestelle({ ...SUCHE, ausbleibt: true, ...wirkt });
    const vorher = await gehaltene(nachbau);
    const abbruch = new AbortController();
    const abgebrochen = assert.rejects(sucheNach(nachbau, "abgebrochen", abbruch.signal), { name: "AbortError" });
    await nachbau.warteAufAnfragen(t, SUCHE);
    const waehrenddessen = await gehaltene(nachbau);
    abbruch.abort();
    await abgebrochen;
    await offeneAnfragenBis(nachbau, ruhe);
    assert.deepEqual({ vorher, waehrenddessen, nachher: await gehaltene(nachbau) }, { vorher: 0, waehrenddessen: 1, nachher: 0 });
  });

  test(`Ersatz-Server: GET /status zaehlt eine Anfrage, deren Antwort ausbleibt (${fall}), als gehalten, bis der Test die Bestellung zuruecknimmt`, ZEITGRENZE, async (t) => {
    const nachbau = await starteNachbau(t);
    const bestellung = await nachbau.bestelle({ ...SUCHE, ausbleibt: true, ...wirkt });
    const vorher = await gehaltene(nachbau);
    const gehalten = sucheNach(nachbau, "Zahnarzt");
    await nachbau.warteAufAnfragen(t, SUCHE);
    const waehrenddessen = await gehaltene(nachbau);
    await nachbau.nimmZurueck(bestellung);
    assert.equal(await gehalten, 200);
    assert.deepEqual({ vorher, waehrenddessen, nachher: await gehaltene(nachbau) }, { vorher: 0, waehrenddessen: 1, nachher: 0 });
  });
}

test("Ersatz-Server: eine Bestellung, die es nicht gibt, laesst sich nicht zuruecknehmen, und die Meldung nennt sie", ZEITGRENZE, async (t) => {
  const nachbau = await starteNachbau(t);
  const antwort = await sendeRuecknahme(nachbau, "gibt-es-nicht");
  const text = await antwort.text();
  assert.equal(antwort.status, 404, `bekam: ${text}`);
  assert.match(JSON.parse(text).fehler, /gibt-es-nicht/);
});

for (const [fall, kopf] of [["ohne Zugang", {}], ["mit falschem Zugang", { authorization: `Bearer ${ERSATZ_ZUGANG_FALSCH}` }]]) {
  test(`Ersatz-Server: ${fall} laesst sich keine Bestellung zuruecknehmen, sie gilt weiter`, ZEITGRENZE, async (t) => {
    const nachbau = await starteNachbau(t);
    const bestellung = await nachbau.bestelle({ ...SUCHE, status: 503 });
    assert.equal((await sendeRuecknahme(nachbau, bestellung, kopf)).status, 401);
    assert.equal(await sucheNach(nachbau, "danach"), 503);
  });
}
