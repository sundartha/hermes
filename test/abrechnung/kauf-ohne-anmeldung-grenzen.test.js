import assert from "node:assert/strict";
import { test } from "node:test";

import { steuereTestUhr } from "../../src/utils/zeitquelle.ts";
import { bestehendesKonto } from "../helpers/kauf-ohne-anmeldung-faelle.js";
import { mitHermes } from "../helpers/kauf-ohne-anmeldung.js";

const ZEITGRENZE = { timeout: 120_000 };
const HTTP_OK = 200;
const HTTP_VERBOTEN = 403;
const HTTP_ZU_VIELE = 429;
const MS_JE_MINUTE = 60_000;
const FENSTER_MINUTEN = 15;
const AUFRUFE_JE_FENSTER = 20;
const AUFRUFE_JE_KAUF = 2;
const ANSCHLUSS = "10.30.0.1";
const NACHBAR = "10.30.0.2";
const FREMDE_SEITE = "https://fremd.example";

test("Nach 20 Aufrufen in 15 Minuten bremst Hermes Besucher desselben Anschlusses an beiden Wegen, ohne Stripe zu fragen; Nachbarn und Angemeldete kaufen weiter", ZEITGRENZE, async (t) => {
  await mitHermes(t, async (hermes) => {
    steuereTestUhr({ art: "anhalten" });
    const besucher = hermes.neuerBrowser({ von: ANSCHLUSS });
    for (let kauf = 1; kauf <= AUFRUFE_JE_FENSTER / AUFRUFE_JE_KAUF; kauf += 1) {
      await besucher.oeffneKasse();
      const { status, roh } = await besucher.drueckeKnopf();
      assert.equal(status, HTTP_OK, `Kaufversuch ${kauf} ist noch erlaubt: ${roh}`);
    }

    const bisher = hermes.anbieter.aufrufe.length;
    assert.equal((await besucher.oeffne()).status, HTTP_ZU_VIELE);
    assert.equal((await besucher.drueckeKnopf()).status, HTTP_ZU_VIELE);
    assert.equal((await hermes.neuerBrowser({ von: ANSCHLUSS }).oeffne()).status, HTTP_ZU_VIELE, "ein frischer Browser hilft nicht");
    assert.equal(hermes.anbieter.aufrufe.length, bisher, "gebremste Aufrufe erreichen weder Stripe noch WorkOS");

    await hermes.neuerBrowser({ von: NACHBAR }).oeffneKasse();
    const { nutzer } = await bestehendesKonto(hermes);
    const kunde = hermes.neuerBrowser({ von: ANSCHLUSS });
    kunde.setze(await hermes.anmelden(nutzer));
    await kunde.oeffneKasse();

    steuereTestUhr({ art: "vorstellen", ms: (FENSTER_MINUTEN - 1) * MS_JE_MINUTE });
    assert.equal((await besucher.oeffne()).status, HTTP_ZU_VIELE, "nach 14 Minuten noch gebremst");
    steuereTestUhr({ art: "vorstellen", ms: MS_JE_MINUTE });
    await besucher.oeffneKasse();
  });
});

test("Eine fremde Seite kann im Browser eines Besuchers weder eine Kasse öffnen noch den Knopf drücken", ZEITGRENZE, async (t) => {
  await mitHermes(t, async (hermes) => {
    const browser = hermes.neuerBrowser();
    await browser.oeffneKasse();
    const bisher = hermes.anbieter.aufrufe.length;

    assert.equal((await browser.oeffne("starter", { origin: FREMDE_SEITE })).status, HTTP_VERBOTEN);
    assert.equal((await browser.drueckeKnopf({ origin: FREMDE_SEITE })).status, HTTP_VERBOTEN);
    assert.equal(hermes.anbieter.aufrufe.length, bisher, "weder Stripe noch WorkOS werden gefragt");
  });
});
