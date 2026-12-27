import assert from "node:assert/strict";
import test from "node:test";

import { ERSATZ_ZUGANG_FALSCH } from "../gemeinsam/erfundene-geheimnisse.js";
import { frageMitschrift, leseAnfragen, starteNachbau } from "../gemeinsam/nachbau.js";
import { offeneAnfragenBis, starteErsatz, ZUGANGS_KOPF } from "./ersatz-starten.js";

const ZEITGRENZE = Object.freeze({ timeout: 60_000 });
const SUCHE = Object.freeze({ methode: "POST", pfad: "/search" });

async function sende(ersatz, weg, { kopf = {}, inhalt } = {}) {
  const [methode, pfad] = weg.split(" ");
  const antwort = await ersatz.hole(pfad, { method: methode, headers: kopf, body: inhalt });
  await antwort.arrayBuffer();
  return antwort.status;
}

const sucheNach = (ersatz, query) => sende(ersatz, "POST /search", { inhalt: JSON.stringify({ query }) });

const stelleMitschrift = (ersatz, mitschrift) =>
  sende(ersatz, "POST /ersatz/einstellungen", { kopf: ZUGANGS_KOPF, inhalt: JSON.stringify({ mitschrift }) });

const wege = (anfragen) => anfragen.map(({ methode, pfad }) => `${methode} ${pfad}`);

test("Mitschrift des Ersatz-Servers: zu einem Weg stehen nur dessen Anfragen da, in der Reihenfolge des Eingangs und mit unveraendertem Inhalt", ZEITGRENZE, async (t) => {
  const nachbau = await starteNachbau(t);
  await sucheNach(nachbau, "Öffnungszeiten");
  await sende(nachbau, "GET /v1/convai/conversations/conv_a");
  await sucheNach(nachbau, "Anfahrt");
  assert.deepEqual((await nachbau.anfragen(SUCHE)).map(({ inhalt }) => inhalt), ['{"query":"Öffnungszeiten"}', '{"query":"Anfahrt"}']);
});

test("Mitschrift des Ersatz-Servers: eine Anfrage steht mit Methode, Pfad, Abfrage, Kopfzeilen und Inhalt da", ZEITGRENZE, async (t) => {
  const nachbau = await starteNachbau(t);
  await sende(nachbau, "POST /search?seite=2", { kopf: { "X-Api-Key": "erfunden" }, inhalt: '{"query":"Zahnarzt"}' });
  const [{ methode, pfad, abfrage, kopf, inhalt }] = await nachbau.anfragen(SUCHE);
  assert.deepEqual(
    { methode, pfad, abfrage, schluessel: kopf["x-api-key"], inhalt },
    { methode: "POST", pfad: "/search", abfrage: "seite=2", schluessel: "erfunden", inhalt: '{"query":"Zahnarzt"}' },
  );
});

test("Mitschrift des Ersatz-Servers: die Abfrage steht unveraendert da, auch wenn derselbe Name mehrmals gesendet wurde", ZEITGRENZE, async (t) => {
  const nachbau = await starteNachbau(t);
  await sende(nachbau, "GET /v1/subscriptions?customer=cus%201&expand[]=data.default_payment_method&expand[]=data.customer");
  const [{ abfrage }] = await nachbau.anfragen({ methode: "GET", pfad: "/v1/subscriptions" });
  assert.equal(abfrage, "customer=cus%201&expand[]=data.default_payment_method&expand[]=data.customer");
});

test("Mitschrift des Ersatz-Servers: eine Anfrage ohne Fragezeichen im Pfad hat als Abfrage einen leeren Text", ZEITGRENZE, async (t) => {
  const nachbau = await starteNachbau(t);
  await sucheNach(nachbau, "Anfahrt");
  const [{ abfrage }] = await nachbau.anfragen(SUCHE);
  assert.equal(abfrage, "");
});

test("Mitschrift des Ersatz-Servers: ein bestimmtes Gespraech laesst sich einzeln nachlesen, mit der Vorlage alle", ZEITGRENZE, async (t) => {
  const nachbau = await starteNachbau(t);
  await sende(nachbau, "GET /v1/convai/conversations/conv_a");
  await sende(nachbau, "GET /v1/convai/conversations/conv_b");
  assert.deepEqual(wege(await nachbau.anfragen({ methode: "GET", pfad: "/v1/convai/conversations/conv_b" })), ["GET /v1/convai/conversations/conv_b"]);
  assert.deepEqual(wege(await nachbau.anfragen({ methode: "GET", pfad: "/v1/convai/conversations/{conversation_id}" })), [
    "GET /v1/convai/conversations/conv_a",
    "GET /v1/convai/conversations/conv_b",
  ]);
});

test("Mitschrift des Ersatz-Servers: ohne Angabe eines Weges stehen alle Anfragen da, auch abgelehnte, aber keine an den Ersatz-Server selbst", ZEITGRENZE, async (t) => {
  const nachbau = await starteNachbau(t);
  assert.equal(await sende(nachbau, "POST /v2/calls", { inhalt: "{}" }), 401, "ohne Schluessel lehnt der Ersatz-Server die Wahl ab");
  assert.equal(await sende(nachbau, "POST /v2/gibt-es-nicht", { inhalt: "{}" }), 501, "diesen Weg kennt der Ersatz-Server nicht");
  await sende(nachbau, "GET /status");
  await sende(nachbau, "GET /ersatz/pfade");
  await sucheNach(nachbau, "Anfahrt");
  const alle = await nachbau.anfragen();
  assert.deepEqual(
    alle.map(({ methode, pfad, inhalt }) => ({ methode, pfad, inhalt })),
    [
      { methode: "POST", pfad: "/v2/calls", inhalt: null },
      { methode: "POST", pfad: "/v2/gibt-es-nicht", inhalt: null },
      { methode: "POST", pfad: "/search", inhalt: '{"query":"Anfahrt"}' },
    ],
  );
});

test("Mitschrift des Ersatz-Servers: die Frage nach einem unbekannten Weg wird abgelehnt statt mit einer leeren Liste beantwortet", ZEITGRENZE, async (t) => {
  const nachbau = await starteNachbau(t);
  const antwort = await frageMitschrift(nachbau, { methode: "GET", pfad: "/v2/gibt-es-nicht" });
  const text = await antwort.text();
  assert.equal(antwort.status, 400, `bekam: ${text}`);
  assert.match(JSON.parse(text).fehler, /GET \/v2\/gibt-es-nicht/);
});

for (const [fall, kopf] of [["ohne Zugang", {}], ["mit falschem Zugang", { authorization: `Bearer ${ERSATZ_ZUGANG_FALSCH}` }]]) {
  test(`Mitschrift des Ersatz-Servers: ${fall} ist sie nicht lesbar`, ZEITGRENZE, async (t) => {
    const nachbau = await starteNachbau(t);
    assert.equal((await frageMitschrift(nachbau, {}, { kopf })).status, 401);
  });
}

test("Mitschrift des Ersatz-Servers: im Lasttest ist sie aus, und wer sie lesen will, erfaehrt, welche Einstellung fehlt", ZEITGRENZE, async (t) => {
  const ersatz = await starteErsatz(t);
  assert.equal((await ersatz.status()).mitschrift, "aus");
  const antwort = await frageMitschrift(ersatz);
  const text = await antwort.text();
  assert.equal(antwort.status, 409, `bekam: ${text}`);
  assert.match(JSON.parse(text).fehler, /mitschrift/);
});

test("Mitschrift des Ersatz-Servers: Anfragen vor dem Einschalten erscheinen auch danach nicht", ZEITGRENZE, async (t) => {
  const ersatz = await starteErsatz(t);
  await sucheNach(ersatz, "vorher");
  assert.equal(await stelleMitschrift(ersatz, "an"), 200, "die Mitschrift laesst sich einschalten");
  await sucheNach(ersatz, "nachher");
  assert.deepEqual((await leseAnfragen(ersatz, SUCHE)).map(({ inhalt }) => inhalt), ['{"query":"nachher"}']);
});

test("Mitschrift des Ersatz-Servers: Ausschalten leert sie", ZEITGRENZE, async (t) => {
  const nachbau = await starteNachbau(t);
  await sucheNach(nachbau, "vorher");
  assert.equal(await stelleMitschrift(nachbau, "aus"), 200, "die Mitschrift laesst sich ausschalten");
  assert.equal(await stelleMitschrift(nachbau, "an"), 200, "die Mitschrift laesst sich wieder einschalten");
  assert.deepEqual(await nachbau.anfragen(), []);
});

test("Mitschrift des Ersatz-Servers: wer auf zwei Anfragen an einen Weg wartet, bekommt erst nach der zweiten eine Antwort, und andere Wege zaehlen nicht mit", ZEITGRENZE, async (t) => {
  const nachbau = await starteNachbau(t);
  await sucheNach(nachbau, "erste");
  const gewartet = nachbau.warteAufAnfragen(t, SUCHE, 2);
  await sende(nachbau, "GET /v1/convai/conversations/conv_a");
  await sucheNach(nachbau, "zweite");
  assert.deepEqual((await gewartet).map(({ inhalt }) => inhalt), ['{"query":"erste"}', '{"query":"zweite"}']);
});

test("Mitschrift des Ersatz-Servers: sind genug Anfragen schon da, muss niemand warten", ZEITGRENZE, async (t) => {
  const nachbau = await starteNachbau(t);
  await sucheNach(nachbau, "erste");
  await sucheNach(nachbau, "zweite");
  assert.deepEqual((await nachbau.warteAufAnfragen(t, SUCHE, 2)).map(({ inhalt }) => inhalt), ['{"query":"erste"}', '{"query":"zweite"}']);
});

for (const mindestens of ["0", "-1", "1.5", "viele", ""]) {
  test(`Mitschrift des Ersatz-Servers: auf ${JSON.stringify(mindestens)} Anfragen kann niemand warten, die Meldung nennt die Angabe`, ZEITGRENZE, async (t) => {
    const nachbau = await starteNachbau(t);
    const antwort = await frageMitschrift(nachbau, { ...SUCHE, mindestens });
    const text = await antwort.text();
    assert.equal(antwort.status, 400, `bekam: ${text}`);
    assert.match(JSON.parse(text).fehler, /mindestens/);
  });
}

test("Mitschrift des Ersatz-Servers: bricht der Wartende ab, bleibt keine offene Anfrage zurueck, und die naechste wird normal beantwortet", ZEITGRENZE, async (t) => {
  const nachbau = await starteNachbau(t);
  const ruhe = (await nachbau.status()).offeneAnfragen;
  const abbruch = new AbortController();
  const gewartet = assert.rejects(nachbau.warteAufAnfragen(abbruch, SUCHE), { name: "AbortError" }, "ohne passende Anfrage bekommt der Wartende keine Antwort");
  await sende(nachbau, "GET /v1/convai/conversations/conv_a");
  abbruch.abort();
  await gewartet;
  await offeneAnfragenBis(nachbau, ruhe);
  assert.equal(await sucheNach(nachbau, "danach"), 200);
});

test("Ersatz-Server: zwei gleichzeitig laufende Tests sehen weder Bestellungen noch Anfragen des anderen", ZEITGRENZE, async (t) => {
  const [einer, anderer] = await Promise.all([starteNachbau(t), starteNachbau(t)]);
  await einer.bestelle({ ...SUCHE, status: 503, anzahl: "alle" });
  assert.equal(await sucheNach(einer, "von einem"), 503, "beim einen gilt seine Bestellung");
  assert.equal(await sucheNach(anderer, "vom anderen"), 200, "beim anderen gilt sie nicht");
  assert.deepEqual((await anderer.anfragen()).map(({ inhalt }) => inhalt), ['{"query":"vom anderen"}']);
});
