import assert from "node:assert/strict";
import { test } from "node:test";

import { speicherBereiche } from "../../src/store.js";
import { resolveProfileFrom } from "../../src/begriffe/profil.ts";

const MANDANT = "tenant-bereiche-1";
const ANRUF = "call_bereiche_1";

function attrappe() {
  const aufrufe = [];
  const speicher = {
    kundeOderRueckfall: (tenantId) => {
      aufrufe.push(["kundeOderRueckfall", tenantId]);
      return { profile: { allowCalendar: true } };
    },
    setProfile: (tenantId, tier) => {
      aufrufe.push(["setProfile", tenantId, tier]);
      return { changed: ["a", "b"] };
    },
    updateSettings: (tenantId, patch) => {
      aufrufe.push(["updateSettings", tenantId, patch]);
      return { settings: { x: 1 }, changed: ["x"] };
    },
    recordCostProfile: (callId, profil) => {
      aufrufe.push(["recordCostProfile", callId, profil]);
    },
  };
  return { speicher, aufrufe };
}

test("Einstellungen/Profile: jede Bereichsfunktion liefert ein Promise mit dem Ergebnis der Speicherfunktion", async () => {
  const { speicher, aufrufe } = attrappe();
  const bereiche = speicherBereiche(speicher);
  const profil = bereiche.einstellungen.resolveProfile(MANDANT);
  assert.ok(profil instanceof Promise);
  assert.deepEqual(await profil, resolveProfileFrom(MANDANT, { allowCalendar: true }));
  assert.deepEqual(await bereiche.einstellungen.setProfile(MANDANT, "pro"), { changed: ["a", "b"] });
  const ergebnis = await bereiche.einstellungen.updateSettings(MANDANT, { k: "v" });
  assert.deepEqual(ergebnis.settings, { x: 1 });
  assert.deepEqual(ergebnis.changed, ["x"]);
  assert.equal(await bereiche.einstellungen.recordCostProfile(ANRUF, "el"), undefined);
  assert.deepEqual(aufrufe, [
    ["kundeOderRueckfall", MANDANT],
    ["setProfile", MANDANT, "pro"],
    ["updateSettings", MANDANT, { k: "v" }],
    ["recordCostProfile", ANRUF, "el"],
  ]);
});

test("Einstellungen/Profile: Speicherfunktionen werden erst beim Aufruf gelesen", async () => {
  const { speicher } = attrappe();
  const bereiche = speicherBereiche(speicher);
  speicher.kundeOderRueckfall = () => ({ profile: { allowConsult: true } });
  assert.equal((await bereiche.einstellungen.resolveProfile(MANDANT)).allowConsult, true);
});

test("Einstellungen/Profile: ein Wurf der Speicherfunktion wird zur Ablehnung", async () => {
  const { speicher } = attrappe();
  speicher.recordCostProfile = () => {
    throw new Error("unbekanntes Kostenprofil");
  };
  await assert.rejects(speicherBereiche(speicher).einstellungen.recordCostProfile(ANRUF, "x"), /unbekanntes Kostenprofil/);
});
