import { test } from "node:test";

import {
  anrufVon,
  AUSGEHEND,
  EINGEHEND,
  einzigerGrund,
  laufeAufraeumen,
  nenntGenauDieAnrufe,
} from "./aufraeumen-welt.js";

const HTTP_ZU_VIELE = 429;
const HAENGT = Object.freeze({ status: "active" });
const EINGABE_ABGELEHNT = "The request was rejected. Please check the input and try again.";

const STARTFEHLER = [
  ["place_call die Eingabe ablehnt", AUSGEHEND, { startFehlertext: EINGABE_ABGELEHNT }],
  [
    "place_call einen unbekannten Fehler nennt",
    AUSGEHEND,
    { startFehlertext: "Something went wrong." },
  ],
  ["place_call mit 502 endet", AUSGEHEND, { startAntwort: "gateway" }],
  ["place_call wegen Auslastung abgelehnt wird", AUSGEHEND, { ausgelastet: true }],
  ["das Ausloesen eines eingehenden Anrufs mit 502 endet", EINGEHEND, { startAntwort: "gateway" }],
  [
    "das Ausloesen eines eingehenden Anrufs mit 429 endet",
    EINGEHEND,
    { eingehendStatus: HTTP_ZU_VIELE },
  ],
];

for (const [name, kunde, fall] of STARTFEHLER) {
  test(`Lastlauf aufraeumen: sieht der Kunde einen Fehler, weil ${name}, und der Anruf haengt trotzdem in Hermes, ist der Lauf rot und nennt ihn`, async (t) => {
    const id = "call_ohne_wissen_des_kunden";
    const lauf = await laufeAufraeumen(t, {
      faelle: { [kunde]: fall },
      anrufe: { [kunde]: null },
      weitere: [{ kunde, id, ...HAENGT }],
    });
    if (!lauf) return;
    nenntGenauDieAnrufe(einzigerGrund(lauf), [id]);
  });
}

test("Lastlauf aufraeumen: bekam ein Kunde auf place_call eine Kennung, die Hermes nicht kennt, ist er rot und nennt sie", async (t) => {
  const lauf = await laufeAufraeumen(t, { anrufe: { [AUSGEHEND]: null } });
  if (!lauf) return;
  nenntGenauDieAnrufe(einzigerGrund(lauf), [anrufVon(AUSGEHEND)]);
});
