import assert from "node:assert/strict";
import { test } from "node:test";

import { MAX_FEHLERQUOTE_PROZENT } from "../../scripts/last/schwellen.mjs";
import {
  anrufVon,
  AUSGEHEND,
  EINGEHEND,
  einzigerGrund,
  istGruen,
  laufeAufraeumen,
  nenntGenauDieAnrufe,
  OBERGRENZE_MIN,
  urteilVon,
} from "./aufraeumen-welt.js";
import { baueErsatz } from "./ersatz-attrappe.js";

const HTTP_SERVERFEHLER = 500;
const UEBER_JEDEM_BUDGET_MS = 60_000;
const HAENGT = Object.freeze({ status: "active" });

test("Lastlauf aufraeumen: sind alle Anrufe beendet, ist er gruen, auch wenn Kunden Fehler sahen, ein Anruf scheiterte und eine Route zu langsam war", async (t) => {
  const faelle = {
    0: { endstatus: "failed" },
    1: { waehlenMs: UEBER_JEDEM_BUDGET_MS },
    2: { abgelehnt: true },
    3: { loginStatus: HTTP_SERVERFEHLER },
  };
  const lauf = await laufeAufraeumen(t, {
    kunden: [0, 1, 2, 3],
    faelle,
    anrufe: { 0: { status: "failed" } },
  });
  if (!lauf) return;
  istGruen(lauf);
  const { fehlerquoteProzent, verloreneAnrufe, routen } = lauf.ergebnis;
  assert.ok(
    fehlerquoteProzent >= MAX_FEHLERQUOTE_PROZENT,
    `das Ergebnis nennt die Fehlerquote, mit der jede andere Art rot wäre, war ${fehlerquoteProzent}`,
  );
  assert.equal(verloreneAnrufe, 1, "das Ergebnis nennt den verlorenen Anruf");
  const anrufstart = routen.find(({ name }) => name === "route_place_call");
  assert.ok(anrufstart.istMs > anrufstart.budgetMs, "das Ergebnis nennt die langsame Route");
});

for (const [name, haengende] of [
  ["ein ausgehender Anruf", [AUSGEHEND]],
  ["ein eingehender Anruf", [EINGEHEND]],
  ["zwei Anrufe", [EINGEHEND, AUSGEHEND]],
]) {
  test(`Lastlauf aufraeumen: stehen nach ${OBERGRENZE_MIN} Minuten noch Anrufe auf „laufend“, ist er rot und nennt Zahl und Kennungen: ${name}`, async (t) => {
    const lauf = await laufeAufraeumen(t, {
      anrufe: Object.fromEntries(haengende.map((kunde) => [kunde, HAENGT])),
    });
    if (!lauf) return;
    nenntGenauDieAnrufe(einzigerGrund(lauf), haengende.map(anrufVon));
    assert.equal(lauf.gewartetMin, OBERGRENZE_MIN);
  });
}

const ohneZaehler = (stand) => Response.json({ ...stand, gescheiterteAuflegebefehle: undefined });

for (const [name, fall] of [
  ["kein Auflegebefehl gescheitert ist", { gescheiterteAuflegebefehle: 0 }],
  [
    "der Ersatz-Server die Zahl gescheiterter Auflegebefehle nicht nennt",
    { ersatz: baueErsatz({ status: ohneZaehler }) },
  ],
]) {
  test(`Lastlauf aufraeumen: er hat nichts geprueft und ist rot, wenn ${name}`, async (t) => {
    const lauf = await laufeAufraeumen(t, fall);
    if (!lauf) return;
    assert.match(einzigerGrund(lauf), /aufleg/i);
  });
}

test("Lastlauf aufraeumen: er hat nichts geprueft und ist rot, wenn kein Kunde bis zu einem Anruf kam", async (t) => {
  const lauf = await laufeAufraeumen(t, {
    kunden: [0],
    faelle: { 0: { loginStatus: HTTP_SERVERFEHLER } },
  });
  if (!lauf) return;
  const { gruen, gruende } = urteilVon(lauf);
  assert.equal(gruen, false);
  assert.ok(
    gruende.some((grund) => /kunde/i.test(grund)),
    `ein Grund sagt, dass Kunden fehlen, war: ${gruende.join(" | ")}`,
  );
});

test("Lastlauf aufraeumen: fehlt ein Kunde des Laufs in der Datenbank, ist er rot und nennt genau diesen Kunden", async (t) => {
  const lauf = await laufeAufraeumen(t, {
    faelle: { [AUSGEHEND]: { abgelehnt: true } },
    ohneKonto: [AUSGEHEND],
  });
  if (!lauf) return;
  const grund = einzigerGrund(lauf);
  const genannt = [...lauf.emails]
    .filter(([, email]) => grund.includes(email))
    .map(([kunde]) => kunde);
  assert.deepEqual(genannt, [AUSGEHEND], grund);
});

test("Lastlauf aufraeumen: er hat nichts geprueft und ist rot, wenn Hermes zu allen Kunden nur Anrufe von vor dem Lauf kennt", async (t) => {
  const abgelehnt = { abgelehnt: true };
  const weitere = [{ kunde: AUSGEHEND, id: "call_vom_letzten_lauf", vorMinuten: 5 }];
  const lauf = await laufeAufraeumen(t, {
    kunden: [1, 2],
    faelle: { 1: abgelehnt, 2: abgelehnt },
    weitere,
  });
  if (!lauf) return;
  assert.match(einzigerGrund(lauf), /anruf/i);
});

test("Lastlauf aufraeumen: von mehreren haengenden Anrufen zaehlt nur der eigene, nicht der eines fremden Kunden oder der eines eigenen Kunden von vor dem Lauf", async (t) => {
  const weitere = [
    { kunde: AUSGEHEND, id: "call_von_frueher", vorMinuten: 5, ...HAENGT },
    { email: "k6-bestand-7@last.invalid", id: "call_eines_fremden", ...HAENGT },
  ];
  const lauf = await laufeAufraeumen(t, { anrufe: { [AUSGEHEND]: HAENGT }, weitere });
  if (!lauf) return;
  nenntGenauDieAnrufe(einzigerGrund(lauf), [anrufVon(AUSGEHEND)]);
});
