import assert from "node:assert/strict";
import { after, test } from "node:test";

import { verlangeEingestelltenKunden } from "../gemeinsam/kundenregel.js";
import { leitzahl, starteHermesMitExport } from "./kundenkennzahlen-hermes.js";

const ZEITGRENZE = { timeout: 120_000 };
const WOCHE = "2027-01-04";
const VOR_DER_WOCHE = "2027-01-02T10:00:00.000Z";
const DIENSTAG_DANACH = "2027-01-12T10:00:00.000Z";
const MITTWOCH_DANACH = "2027-01-13T10:00:00.000Z";

const hermes = await starteHermesMitExport(after);
await verlangeEingestelltenKunden(hermes.sql, ["kundenmail"]);

test("Enden die Abos zweier Kunden erst nach der Woche, zählen beide in dieser Woche noch als zahlend", ZEITGRENZE, async (t) => {
  for (const kunde of ["kunde-a", "kunde-b"]) {
    const abo = `sub_${kunde}`;
    await hermes.legeKundenAn(kunde, { abo, aboZustand: "beendet" });
    await hermes.kundenmail({ kunde, abo, anlass: "vertrag", am: VOR_DER_WOCHE });
    await hermes.kundenmail({ kunde, abo, anlass: "abo_ende", am: DIENSTAG_DANACH });
  }

  await hermes.laufAm(MITTWOCH_DANACH);

  assert.deepEqual(leitzahl(await hermes.naechsterExport(t), WOCHE).zahlende, [2]);
});
