import { test } from "node:test";
import assert from "node:assert/strict";

import { aboAngelegt, gekauftesAbo, mitHermes } from "../helpers/vertragsbestaetigung-ablauf.js";
import { pdfText } from "../helpers/pdf-anhang.js";
import { ONLINE_WIDERRUF_SATZ, ohneUmbruch } from "../helpers/online-widerruf.js";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const ABGESCHLOSSEN_S = Date.UTC(2026, 11, 24, 10, 0) / 1000;

for (const [sprache, andere] of [
  ["de", "en"],
  ["en", "de"],
]) {
  test(
    `Kauf auf ${sprache === "de" ? "Deutsch" : "Englisch"}: an der Vertragsbestätigung hängt genau ein PDF, und dessen Widerrufsbelehrung enthält den Satz zum Online-Widerruf unter https://sundartha.com/widerruf in der Sprache des Kaufs`,
    { timeout: ZEITGRENZE_MS },
    async (t) => {
      const abo = gekauftesAbo({ sprache, tarif: "starter", abgeschlossen: ABGESCHLOSSEN_S });
      await mitHermes(t, { abos: [abo] }, async (hermes) => {
        assert.equal((await hermes.sende(aboAngelegt(abo))).status, HTTP_OK, "Stripe bekommt 200");
        await hermes.kundenmailLauf();
        const mails = hermes.mailsAnKunden();
        assert.equal(mails.length, 1, "genau eine Vertragsbestätigung an die Kontoadresse");
        assert.equal(mails[0].anhaenge.length, 1, "genau ein Anhang");
        const text = ohneUmbruch(await pdfText(mails[0].anhaenge[0]));
        assert.ok(
          text.includes(ONLINE_WIDERRUF_SATZ[sprache]),
          `der Satz zum Online-Widerruf fehlt im PDF: „${ONLINE_WIDERRUF_SATZ[sprache]}“`,
        );
        assert.ok(
          !text.includes(ONLINE_WIDERRUF_SATZ[andere]),
          "der Satz steht nicht zusätzlich in der anderen Sprache im PDF",
        );
      });
    },
  );
}
