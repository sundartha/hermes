import assert from "node:assert/strict";
import { after, test } from "node:test";

import { mailadresseVon, starteHermesMitNachbau } from "../gemeinsam/abo-kunde-am-nachbau.js";
import { starterBestand } from "../gemeinsam/stripe-bestand.js";

const DASHBOARD = "/api/self-service/state";
const BEZAHLSEITE = "/api/self-service/billing/subscription";
const ABO_BEENDET = Object.freeze({ abos: [], rechnungen: [] });

const { angemeldeterKunde, gesperrterKunde, hermesMitAnmeldung, sql } = await starteHermesMitNachbau({ after });
const bei = await hermesMitAnmeldung({ adminEmails: [mailadresseVon("betreiberin"), mailadresseVon("betreiber-ohne-abo")] });

const betreiberin = await angemeldeterKunde("betreiberin", starterBestand("betreiberin"));
const kundin = await angemeldeterKunde("kundin", starterBestand("kundin"));
const betreiberOhneAbo = await gesperrterKunde("betreiber-ohne-abo", starterBestand("betreiber-ohne-abo", ABO_BEENDET));
const kundinOhneAbo = await gesperrterKunde("kundin-ohne-abo", starterBestand("kundin-ohne-abo", ABO_BEENDET));
const nurInDatenbankAdmin = await angemeldeterKunde("nur-rolle", starterBestand("nur-rolle"));
await sql("UPDATE account SET role = 'admin' WHERE email = $1", [mailadresseVon("nur-rolle")]);

for (const { satz, konto, pfad, betreiber } of [
  { satz: "Das Dashboard erkennt eine Betreiberin und kann ihr die Kundenwünsche verlinken", konto: betreiberin, pfad: DASHBOARD, betreiber: true },
  { satz: "Das Dashboard einer Kundin erfährt nichts von einer Betreiberansicht", konto: kundin, pfad: DASHBOARD, betreiber: undefined },
  { satz: "Die Bezahlseite erkennt einen Betreiber, dessen Abo beendet ist", konto: betreiberOhneAbo, pfad: BEZAHLSEITE, betreiber: true },
  { satz: "Die Bezahlseite einer Kundin ohne Abo erfährt nichts von einer Betreiberansicht", konto: kundinOhneAbo, pfad: BEZAHLSEITE, betreiber: undefined },
  { satz: "Das Dashboard verlinkt die Kundenwünsche nicht, wenn ein Konto nur in der Datenbank als Admin markiert ist", konto: nurInDatenbankAdmin, pfad: DASHBOARD, betreiber: undefined },
]) {
  test(satz, async () => {
    const { status, body } = await konto.hole(pfad, bei);
    assert.deepEqual({ status, betreiber: body.betreiber }, { status: 200, betreiber });
  });
}

test("Wer als Betreiber eingetragen ist und kein laufendes Abo hat, bekommt die Liste der Kundenwünsche", async () => {
  assert.deepEqual(await betreiberOhneAbo.hole("/api/admin/wuensche", bei), { status: 200, body: { wuensche: [], weitere: false } });
});
