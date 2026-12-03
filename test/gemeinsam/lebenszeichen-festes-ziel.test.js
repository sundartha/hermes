import { test } from "node:test";
import assert from "node:assert/strict";
import {
  lebenszeichenZeilen,
  meldeZielOhneLauscher,
  mitLebenszeichenDienst,
  wirdWahr,
} from "./lebenszeichen-hilfe.mjs";

const MELDUNGEN_MINDESTENS = 2;

test("Lebenszeichen: ein Ziel ohne Lauscher, das kein Test belegen kann, nennt ECONNREFUSED ohne Adresse, der Takt läuft weiter", async () => {
  const { adresse, adressTeile } = meldeZielOhneLauscher();
  await mitLebenszeichenDienst(
    { HERZSCHLAG_URL: adresse, HERZSCHLAG_TAKT_MS: "20" },
    async (dienst) => {
      const genug = await wirdWahr(
        () =>
          lebenszeichenZeilen(dienst).filter((zeile) => zeile.includes("ECONNREFUSED")).length >=
          MELDUNGEN_MINDESTENS,
      );
      assert.equal(genug, true, "Lebenszeichen: weniger als 2 Zeilen mit ECONNREFUSED");
      for (const teil of adressTeile) {
        assert.equal(dienst.stdout.includes(teil), false, "Lebenszeichen: Adresse im Log");
      }
    },
  );
});
