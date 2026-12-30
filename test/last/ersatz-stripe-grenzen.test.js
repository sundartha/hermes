import assert from "node:assert/strict";
import test from "node:test";

import { aufrufErlaubt } from "../../scripts/ersatz/stripe-grenzen.mjs";
import { ZUGANGS_KOPF } from "./ersatz-starten.js";
import { rufeStripe, rufeStripeMehrmals, starteErsatzMitStehenderUhr, zaehleAntworten } from "./stripe-grenzen-welt.js";

const ZEITGRENZE = Object.freeze({ timeout: 60_000 });
const HTTP_OK = 200;
const HTTP_ZU_VIELE = 429;
const ECHT = Object.freeze({ stripeGrenzen: "echt" });
const KASSEN = "/v1/checkout/sessions";
const KASSENFELDER = Object.freeze({ mode: "subscription", ui_mode: "elements", "line_items[0][price]": "price_grenzen" });
const EREIGNISSE_LESEN = Object.freeze({ pfad: "/v1/events" });
const KUNDEN_ANLEGEN = Object.freeze({ methode: "POST", pfad: "/v1/customers", felder: { email: "kaeufer@last.invalid" } });
const PREIS_LESEN = Object.freeze({ pfad: "/v1/prices/price_grenzen" });
const ABOS_LESEN = Object.freeze({ pfad: "/v1/subscriptions" });

const KASSE_LESEN = "GET /v1/checkout/sessions/{session}";
const KASSE_AENDERN = "POST /v1/checkout/sessions/{session}";
const aufrufe = (anzahl, art, zeitMs) => Array.from({ length: anzahl }, () => ({ art, zeitMs }));
const vierArtenJe = (anzahl, zeitMs) => ["GET /v1/events", "GET /v1/subscriptions", "GET /v1/invoices", "POST /v1/customers"].flatMap((art) => aufrufe(anzahl, art, zeitMs));

for (const [fall, bisher, { art, zeitMs }, erwartet] of [
  ["der 25. Aufruf derselben Art in einer Sekunde geht durch", aufrufe(24, KASSE_LESEN, 10_000), { art: KASSE_LESEN, zeitMs: 10_500 }, { erlaubt: true }],
  ["der 26. Aufruf derselben Art in einer Sekunde ist zu viel", aufrufe(25, KASSE_LESEN, 10_000), { art: KASSE_LESEN, zeitMs: 10_999 }, { erlaubt: false, grund: "endpoint-rate" }],
  ["das gilt auch über den Wechsel zur nächsten vollen Sekunde hinweg", aufrufe(25, KASSE_LESEN, 10_900), { art: KASSE_LESEN, zeitMs: 11_100 }, { erlaubt: false, grund: "endpoint-rate" }],
  ["eine Sekunde später geht dieselbe Art wieder", aufrufe(25, KASSE_LESEN, 10_000), { art: KASSE_LESEN, zeitMs: 11_000 }, { erlaubt: true }],
  ["nach 25 Mal Lesen geht das Ändern noch, denn GET und POST sind zwei Arten", aufrufe(25, KASSE_LESEN, 10_000), { art: KASSE_AENDERN, zeitMs: 10_000 }, { erlaubt: true }],
  ["der 100. Aufruf insgesamt geht durch", [...vierArtenJe(24, 10_000), ...aufrufe(3, KASSE_LESEN, 10_000)], { art: KASSE_AENDERN, zeitMs: 10_999 }, { erlaubt: true }],
  ["der 101. Aufruf insgesamt ist zu viel", vierArtenJe(25, 10_000), { art: KASSE_LESEN, zeitMs: 10_999 }, { erlaubt: false, grund: "global-rate" }],
  ["eine Sekunde nach 100 Aufrufen geht es weiter", vierArtenJe(25, 10_000), { art: KASSE_LESEN, zeitMs: 11_000 }, { erlaubt: true }],
]) {
  test(`Grenzen von Stripe: ${fall}`, () => {
    assert.deepEqual(aufrufErlaubt({ bisher, art, zeitMs }), erwartet);
  });
}

async function oeffneKasse(ersatz) {
  const { status, inhalt } = await rufeStripe(ersatz, { methode: "POST", pfad: KASSEN, felder: KASSENFELDER });
  assert.equal(status, HTTP_OK, `die Kasse lässt sich öffnen: ${JSON.stringify(inhalt)}`);
  return `${KASSEN}/${inhalt.id}`;
}

test("Mit den Grenzen von Stripe weist der Ersatz-Server nach 25 Mal Lesen einer Kasse auch das Lesen einer anderen mit 429 endpoint-rate ab, das Ändern nicht", ZEITGRENZE, async (t) => {
  const ersatz = await starteErsatzMitStehenderUhr(t, ECHT);
  const [eine, andere] = [await oeffneKasse(ersatz), await oeffneKasse(ersatz)];

  const gelesen = await rufeStripeMehrmals(ersatz, 25, { pfad: eine });
  const abgewiesen = await rufeStripe(ersatz, { pfad: andere });
  const geaendert = await rufeStripe(ersatz, { methode: "POST", pfad: andere, felder: { "metadata[zustimmung]": "ja" } });

  assert.deepEqual(zaehleAntworten(gelesen), { angenommen: 25, abgewiesen: 0 });
  assert.deepEqual({ status: abgewiesen.status, grund: abgewiesen.grund, meldung: typeof abgewiesen.inhalt.error?.message }, { status: HTTP_ZU_VIELE, grund: "endpoint-rate", meldung: "string" });
  assert.equal(geaendert.status, HTTP_OK);
});

test("Mit den Grenzen von Stripe weist der Ersatz-Server den 101. Aufruf insgesamt mit 429 global-rate ab, auch wenn es der erste seiner Art ist", ZEITGRENZE, async (t) => {
  const ersatz = await starteErsatzMitStehenderUhr(t, ECHT);
  const kasse = await oeffneKasse(ersatz);
  const hundert = [
    ...(await rufeStripeMehrmals(ersatz, 24, { pfad: kasse })),
    ...(await rufeStripeMehrmals(ersatz, 25, EREIGNISSE_LESEN)),
    ...(await rufeStripeMehrmals(ersatz, 25, KUNDEN_ANLEGEN)),
    ...(await rufeStripeMehrmals(ersatz, 25, PREIS_LESEN)),
  ];

  const { status, grund } = await rufeStripe(ersatz, ABOS_LESEN);

  assert.deepEqual(zaehleAntworten(hundert), { angenommen: 99, abgewiesen: 0 }, "mit dem Öffnen der Kasse sind es genau 100 Aufrufe");
  assert.deepEqual({ status, grund }, { status: HTTP_ZU_VIELE, grund: "global-rate" });
});

for (const [fall, einstellungen, erwartet] of [
  ["Ohne eingeschaltete Grenzen nimmt der Ersatz-Server 101 gleiche Aufrufe auf einmal an und zählt keinen als abgewiesen", undefined, { angenommen: 101, abgewiesen: 0 }],
  ["Mit den Grenzen von Stripe nimmt der Ersatz-Server von 28 gleichen Aufrufen 25 an, und /status nennt 3 abgewiesene", ECHT, { angenommen: 25, abgewiesen: 3 }],
]) {
  test(fall, ZEITGRENZE, async (t) => {
    const ersatz = await starteErsatzMitStehenderUhr(t, einstellungen);
    const antworten = await rufeStripeMehrmals(ersatz, erwartet.angenommen + erwartet.abgewiesen, EREIGNISSE_LESEN);
    assert.deepEqual(zaehleAntworten(antworten), erwartet);
    assert.equal((await ersatz.status()).abgewieseneStripeAufrufe, erwartet.abgewiesen);
  });
}

test("Eigene Wege des Ersatz-Servers zählen nicht zu den Grenzen von Stripe: Nach 101 davon geht der nächste Aufruf bei Stripe durch", ZEITGRENZE, async (t) => {
  const ersatz = await starteErsatzMitStehenderUhr(t, ECHT);
  const bestand = { method: "POST", headers: { ...ZUGANGS_KOPF, "content-type": "application/json" }, body: JSON.stringify({ preise: [{ id: "price_grenzen", unit_amount: 799 }] }) };
  const eigene = await Promise.all(Array.from({ length: 101 }, () => ersatz.hole("/ersatz/stripe-bestand", bestand)));

  const { status } = await rufeStripe(ersatz, PREIS_LESEN);

  assert.deepEqual([...new Set(eigene.map((antwort) => antwort.status))], [HTTP_OK]);
  assert.equal(status, HTTP_OK);
});

test("Einen wegen der Grenzen abgewiesenen Aufruf führt der Ersatz-Server bei der Wiederholung mit demselben Idempotency-Key aus", ZEITGRENZE, async (t) => {
  const ersatz = await starteErsatzMitStehenderUhr(t, ECHT);
  await rufeStripeMehrmals(ersatz, 25, KUNDEN_ANLEGEN);
  const mitSchluessel = { ...KUNDEN_ANLEGEN, schluessel: "kunde-mit-wiederholung" };
  const abgewiesen = await rufeStripe(ersatz, mitSchluessel);
  await ersatz.hole("/ersatz/einstellungen", { method: "POST", headers: ZUGANGS_KOPF, body: JSON.stringify({ stripeGrenzen: "aus" }) });

  const wiederholt = await rufeStripe(ersatz, mitSchluessel);

  assert.deepEqual({ vorher: abgewiesen.status, danach: wiederholt.status, angelegt: wiederholt.inhalt.object }, { vorher: HTTP_ZU_VIELE, danach: HTTP_OK, angelegt: "customer" });
});
