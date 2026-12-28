import assert from "node:assert/strict";
import { test } from "node:test";

import { starteNachbau } from "../gemeinsam/nachbau.js";
import { starteHermesAufPglite } from "../pg-helpers.js";

const ZEITGRENZE = Object.freeze({ timeout: 120_000 });
const US_NUMMER = "+14155550100";
const ITALIENISCHES_HANDY = "+393331234567";

async function starteHermes(t, env) {
  const srv = await starteHermesAufPglite({ env });
  t.after(() => srv.stop());
  await srv.hintergrund.abwarten();
  return srv;
}

test("Mit geladener Preisliste nennt Hermes den Minutenpreis, ohne passende Zeile oder mit ungültiger Nummer keinen", ZEITGRENZE, async (t) => {
  const { TELNYX_API_BASE, TELNYX_API_KEY } = (await starteNachbau(t)).umgebungFuerHermes;
  const srv = await starteHermes(t, { TELNYX_API_BASE, TELNYX_API_KEY });
  assert.deepEqual(
    {
      italienischesHandy: await srv.preisJeMinute({ von: US_NUMMER, nach: ITALIENISCHES_HANDY }),
      ausDeutschland: await srv.preisJeMinute({ von: "+491713920012", nach: ITALIENISCHES_HANDY }),
      deutschesFestnetzImInland: await srv.preisJeMinute({ von: "+491713920012", nach: "+49301234567" }),
      zielOhneZeile: await srv.preisJeMinute({ von: US_NUMMER, nach: "+999123456" }),
      eigeneNummerLeer: await srv.preisJeMinute({ von: "", nach: ITALIENISCHES_HANDY }),
      eigeneNummerUnterdrueckt: await srv.preisJeMinute({ von: "anonymous", nach: ITALIENISCHES_HANDY }),
      zielZuLang: await srv.preisJeMinute({ von: US_NUMMER, nach: "+3933312345678901" }),
      zielOhnePlus: await srv.preisJeMinute({ von: US_NUMMER, nach: "393331234567" }),
    },
    {
      italienischesHandy: 250_100,
      ausDeutschland: 30_100,
      deutschesFestnetzImInland: 10_000,
      zielOhneZeile: null,
      eigeneNummerLeer: null,
      eigeneNummerUnterdrueckt: null,
      zielZuLang: null,
      zielOhnePlus: null,
    },
  );
});

test("Solange keine Preisliste geladen ist, nennt Hermes keinen Minutenpreis", ZEITGRENZE, async (t) => {
  const srv = await starteHermes(t, { TELNYX_API_KEY: "" });
  assert.equal(await srv.preisJeMinute({ von: US_NUMMER, nach: ITALIENISCHES_HANDY }), null);
});
