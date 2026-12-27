import assert from "node:assert/strict";
import { test } from "node:test";

import { starteHermesAufPostgresBisAustritt } from "../anrufe/hermes-mit-postgres.js";
import { anmeldungMitSystemrolle, fuehreAlsVerwalterAus, legeErbendeRolleAn, vererbeSelbst } from "../gemeinsam/geerbte-systemrolle.js";
import { mitGestartetemHermes, pgStartUmgebung } from "../gemeinsam/pg-start-umgebung.js";
import { genannteReparaturBefehle, reparaturBefehl } from "../gemeinsam/system-leser.js";

const OHNE_PORTAL = { SESSION_SECRET: "" };

test("Erbt die Anmeldung von Hermes die Systemrolle, endet der Start auch ohne Portal mit Exit-Code 1 und nennt je erbendem Eintrag den Befehl, nach dem Hermes wieder startet", async (t) => {
  const lage = await anmeldungMitSystemrolle(t);
  if (!lage) return;
  const zwischenrolle = await mitGestartetemHermes(lage.adresse, OHNE_PORTAL, async () => {
    await vererbeSelbst(lage);
    return legeErbendeRolleAn(t, lage, { anmeldungErbtSie: true });
  });

  const { code, output } = await starteHermesAufPostgresBisAustritt(lage.adresse, pgStartUmgebung(lage.adresse, OHNE_PORTAL));

  assert.equal(code, 1, `erwartet Exit-Code 1, Ausgabe:\n${output}`);
  const befehle = [...new Set(genannteReparaturBefehle(output))];
  assert.deepEqual(
    befehle.toSorted(),
    [
      reparaturBefehl({ mitglied: lage.anmeldung, vergebender: lage.anmeldung }),
      reparaturBefehl({ mitglied: zwischenrolle, vergebender: lage.verwalter }),
    ].toSorted(),
    `die Ausgabe nennt je erbendem Eintrag den Befehl, war:\n${output}`,
  );
  await fuehreAlsVerwalterAus(befehle);
  await mitGestartetemHermes(lage.adresse, OHNE_PORTAL, () => undefined);
});
