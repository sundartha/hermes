import { test } from "node:test";

import {
  anrufVon,
  AUSGEHEND,
  EINGEHEND,
  einzigerGrund,
  laufeAufraeumen,
  nenntGenauDieAnrufe,
} from "./aufraeumen-welt.js";

test("Lastlauf aufraeumen: sehen ein ausgehender und ein eingehender Kunde beim Start einen Fehler (502) und haengen ihre Anrufe trotzdem in Hermes, ist der Lauf rot und nennt genau diese zwei Anrufe", async (t) => {
  const lauf = await laufeAufraeumen(t, {
    faelle: { [AUSGEHEND]: { startAntwort: "gateway" }, [EINGEHEND]: { startAntwort: "gateway" } },
    anrufe: { [AUSGEHEND]: null, [EINGEHEND]: null },
    weitere: [
      { kunde: AUSGEHEND, id: "call_ausgehend_haengt", status: "active" },
      { kunde: EINGEHEND, id: "call_eingehend_haengt", status: "active" },
    ],
  });
  if (!lauf) return;
  nenntGenauDieAnrufe(einzigerGrund(lauf), ["call_ausgehend_haengt", "call_eingehend_haengt"]);
});

test("Lastlauf aufraeumen: bekam ein Kunde auf place_call eine Kennung, die Hermes nicht kennt, ist er rot und nennt sie", async (t) => {
  const lauf = await laufeAufraeumen(t, { anrufe: { [AUSGEHEND]: null } });
  if (!lauf) return;
  nenntGenauDieAnrufe(einzigerGrund(lauf), [anrufVon(AUSGEHEND)]);
});
