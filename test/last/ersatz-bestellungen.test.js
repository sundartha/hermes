import assert from "node:assert/strict";
import test from "node:test";

import { ERSATZ_ZUGANG_FALSCH } from "../gemeinsam/erfundene-geheimnisse.js";
import { bestelle, sendeBestellung } from "../gemeinsam/nachbau.js";
import { starteErsatz, ZUGANGS_KOPF } from "./ersatz-starten.js";

const ZEITGRENZE = Object.freeze({ timeout: 60_000 });
const SUCHE = Object.freeze({ methode: "POST", pfad: "/search" });
const WAHL = Object.freeze({ methode: "POST", pfad: "/v2/calls" });
const GEWOHNTE_TREFFER = Object.freeze(["Ersatz-Treffer: Öffnungszeiten", "Ersatz-Treffer: Anfahrt"]);

const suche = (ersatz) => ersatz.hole("/search", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ query: "Zahnarzt" }) });

async function suchStatus(ersatz) {
  const antwort = await suche(ersatz);
  await antwort.arrayBuffer();
  return antwort.status;
}

async function gespraechsStatus(ersatz, kennung) {
  const antwort = await ersatz.hole(`/v1/convai/conversations/${kennung}`);
  await antwort.arrayBuffer();
  return antwort.status;
}

async function wahlStatus(ersatz, kopf) {
  const antwort = await ersatz.hole("/v2/calls", { method: "POST", headers: { "content-type": "application/json", ...kopf }, body: "{}" });
  await antwort.arrayBuffer();
  return antwort.status;
}

test("Ersatz-Server: eine fuer zwei Anfragen bestellte Antwort kommt genau zweimal, danach antwortet er wieder wie gewohnt", ZEITGRENZE, async (t) => {
  const ersatz = await starteErsatz(t);
  await bestelle(ersatz, { ...SUCHE, status: 503, inhalt: "{}", anzahl: 2 });
  for (const nummer of [1, 2]) {
    const bestellt = await suche(ersatz);
    assert.deepEqual({ status: bestellt.status, art: bestellt.headers.get("content-type"), inhalt: await bestellt.text() }, { status: 503, art: "application/json", inhalt: "{}" }, `Anfrage ${nummer} bekommt die bestellte Antwort`);
  }
  const gewohnt = await suche(ersatz);
  assert.equal(gewohnt.status, 200, "die dritte Anfrage bekommt wieder die gewohnte Antwort");
  assert.deepEqual((await gewohnt.json()).results.map(({ title }) => title), GEWOHNTE_TREFFER);
});

test("Ersatz-Server: mehrere Bestellungen fuer denselben Weg gelten in der Reihenfolge, in der sie aufgegeben wurden", ZEITGRENZE, async (t) => {
  const ersatz = await starteErsatz(t);
  await bestelle(ersatz, { ...SUCHE, status: 503 });
  await bestelle(ersatz, { ...SUCHE, status: 429 });
  assert.deepEqual([await suchStatus(ersatz), await suchStatus(ersatz), await suchStatus(ersatz)], [503, 429, 200]);
});

test("Ersatz-Server: eine Bestellung fuer alle Anfragen gilt fuer jede weitere", ZEITGRENZE, async (t) => {
  const ersatz = await starteErsatz(t);
  await bestelle(ersatz, { ...SUCHE, status: 503, anzahl: "alle" });
  assert.deepEqual([await suchStatus(ersatz), await suchStatus(ersatz), await suchStatus(ersatz)], [503, 503, 503]);
});

for (const inhalt of ["null", "kein json", ""]) {
  test(`Ersatz-Server: der bestellte Inhalt ${JSON.stringify(inhalt)} geht unveraendert hinaus`, ZEITGRENZE, async (t) => {
    const ersatz = await starteErsatz(t);
    await bestelle(ersatz, { ...SUCHE, status: 200, inhalt });
    assert.equal(await (await suche(ersatz)).text(), inhalt);
  });
}

test("Ersatz-Server: eine Bestellung fuer ein bestimmtes Gespraech laesst andere Gespraeche unberuehrt", ZEITGRENZE, async (t) => {
  const ersatz = await starteErsatz(t);
  await bestelle(ersatz, { methode: "GET", pfad: "/v1/convai/conversations/conv_a", status: 200, inhalt: "{}" });
  assert.equal(await gespraechsStatus(ersatz, "conv_b"), 404, "conv_b bleibt unbekannt");
  assert.equal(await gespraechsStatus(ersatz, "conv_a"), 200, "conv_a bekommt die bestellte Antwort");
});

test("Ersatz-Server: eine Bestellung mit der Vorlage eines Weges gilt fuer jedes Gespraech", ZEITGRENZE, async (t) => {
  const ersatz = await starteErsatz(t);
  await bestelle(ersatz, { methode: "GET", pfad: "/v1/convai/conversations/{conversation_id}", status: 200, inhalt: "{}", anzahl: "alle" });
  assert.deepEqual([await gespraechsStatus(ersatz, "conv_a"), await gespraechsStatus(ersatz, "conv_b")], [200, 200]);
});

test("Ersatz-Server: eine Bestellung fuer einen Weg, den kein Anbieter hat, wird abgelehnt, und die Meldung nennt den Weg", ZEITGRENZE, async (t) => {
  const ersatz = await starteErsatz(t);
  for (const [methode, pfad] of [
    ["GET", "/v2/gibt-es-nicht"],
    ["PUT", "/v1/customers"],
    ["GET", "/v1/convai/conversations/conv_a?mit=abfrage"],
    ["GET", "/status"],
    ["GET", "/ersatz/pfade"],
    ["POST", "/ersatz/einstellungen"],
  ]) {
    await t.test(`${methode} ${pfad}`, async () => {
      const antwort = await sendeBestellung(ersatz, { methode, pfad, status: 503 });
      const text = await antwort.text();
      assert.equal(antwort.status, 400, `bekam: ${text}`);
      assert.ok(JSON.parse(text).fehler.includes(`${methode} ${pfad}`), `die Meldung nennt ${methode} ${pfad}, bekam: ${text}`);
    });
  }
});

test("Ersatz-Server: nach einer abgelehnten Bestellung antwortet der Weg wie gewohnt", ZEITGRENZE, async (t) => {
  const ersatz = await starteErsatz(t);
  assert.equal((await sendeBestellung(ersatz, { ...SUCHE, status: 503, anzahl: 0 })).status, 400);
  assert.equal(await suchStatus(ersatz), 200);
});

for (const [fall, kopf] of [["ohne Zugang", {}], ["mit falschem Zugang", { authorization: `Bearer ${ERSATZ_ZUGANG_FALSCH}` }]]) {
  test(`Ersatz-Server: eine Bestellung ${fall} wird mit 401 abgelehnt und wirkt nicht`, ZEITGRENZE, async (t) => {
    const ersatz = await starteErsatz(t);
    assert.equal((await sendeBestellung(ersatz, { ...SUCHE, status: 503 }, kopf)).status, 401);
    assert.equal(await suchStatus(ersatz), 200);
  });
}

test("Ersatz-Server: wer den falschen Schluessel schickt, bekommt trotz Bestellung 401 und verbraucht sie nicht", ZEITGRENZE, async (t) => {
  const ersatz = await starteErsatz(t);
  await bestelle(ersatz, { ...WAHL, status: 503 });
  assert.equal(await wahlStatus(ersatz, { authorization: `Bearer ${ERSATZ_ZUGANG_FALSCH}` }), 401);
  assert.equal(await wahlStatus(ersatz, ZUGANGS_KOPF), 503);
});

test("Ersatz-Server: eine Bestellung geht den zufaelligen Fehlern vor", ZEITGRENZE, async (t) => {
  const ersatz = await starteErsatz(t, {}, { fehlerquote: 100 });
  await bestelle(ersatz, { ...SUCHE, status: 200, inhalt: "{}" });
  assert.deepEqual([await suchStatus(ersatz), await suchStatus(ersatz)], [200, 500]);
});
