import assert from "node:assert/strict";
import { test } from "node:test";

import { starteNachbau } from "../gemeinsam/nachbau.js";
import { LEERE_PREISLISTE } from "../gemeinsam/preisliste-saat.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { KOPFZEILE, sendeGanz, starteTelnyxMitPreisliste } from "./preisliste-anbieter.js";

const ZEITGRENZE = Object.freeze({ timeout: 120_000 });
const US_NUMMER = "+14155550100";
const ITALIENISCHES_HANDY = "+393331234567";
const EIGENE_ZEILE_FUER_EINE_NUMMER = `${KOPFZEILE}GB,United Kingdom,,44,United Kingdom,60,60,0.0120,,NO
GB,United Kingdom,,448001111,United Kingdom - Special,60,60,0.0700,,YES
`;

async function starteHermes(t, env) {
  const srv = await starteHermesAufTestdatenbank({ env, vorStart: LEERE_PREISLISTE });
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

test("Den Preis einer Zeile für genau eine Nummer nennt Hermes nur für diese Nummer, für eine längere den ihres Landes", ZEITGRENZE, async (t) => {
  const { umgebung } = await starteTelnyxMitPreisliste(t, sendeGanz(EIGENE_ZEILE_FUER_EINE_NUMMER));
  const srv = await starteHermes(t, umgebung);
  assert.deepEqual(
    {
      genauDieseNummer: await srv.preisJeMinute({ von: US_NUMMER, nach: "+448001111" }),
      eineZifferLaenger: await srv.preisJeMinute({ von: US_NUMMER, nach: "+4480011112" }),
    },
    { genauDieseNummer: 70_000, eineZifferLaenger: 12_000 },
  );
});

test("Solange keine Preisliste geladen ist, nennt Hermes keinen Minutenpreis", ZEITGRENZE, async (t) => {
  const srv = await starteHermes(t, { TELNYX_API_KEY: "" });
  assert.equal(await srv.preisJeMinute({ von: US_NUMMER, nach: ITALIENISCHES_HANDY }), null);
});
