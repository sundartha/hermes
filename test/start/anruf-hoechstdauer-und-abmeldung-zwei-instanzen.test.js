import assert from "node:assert/strict";
import { test } from "node:test";

import { anrufAnlegen, bisErfuellt, EINMAL, frageGeschlossen, HOECHSTDAUER_GRUND, lebendeInstanz, mitDatenbank, neueInstanzMitKennung, schemaAnlegen, starteTelnyxAttrappe, zeile, ZEITGRENZE_MS } from "./hilfe-7305-uebernahme.js";

const FRIST_BIS_FALLIG_S = 5;

test("Hoechstdauer: B startet, waehrend A lebt und einen Anruf fuehrt; der Anruf endet einmal aufgelegt und einmal abgerechnet, B uebernimmt ihn nicht", { timeout: ZEITGRENZE_MS }, (t) =>
  mitDatenbank(t, async ({ db, sql }) => {
    const attrappe = await starteTelnyxAttrappe(t);
    await schemaAnlegen(t, { db, attrappe });
    const a = await neueInstanzMitKennung(t, { db, sql, attrappe });
    await anrufAnlegen(sql, { id: "call_hd_lebend", besitzer: a.kennung, maxDauerS: FRIST_BIS_FALLIG_S });
    await neueInstanzMitKennung(t, { db, sql, attrappe });
    const ende = await bisErfuellt(async () => {
      const stand = await zeile(sql, "call_hd_lebend");
      return stand.status !== "active" && stand.billed_at !== null && stand;
    }, "der Anruf ist beendet und abgerechnet");
    assert.equal(ende.failure_reason, HOECHSTDAUER_GRUND);
    assert.notEqual(ende.billed_at, null);
    assert.equal(ende.instanz, a.kennung);
    assert.equal(attrappe.auflegen("CA_call_hd_lebend"), EINMAL);
  }),
);

test("Uebernahme: meldet sich A ab, nimmt B den aktiven Anruf von A und schliesst die offene Rueckfrage", { timeout: ZEITGRENZE_MS }, (t) =>
  mitDatenbank(t, async ({ db, sql }) => {
    const attrappe = await starteTelnyxAttrappe(t);
    await schemaAnlegen(t, { db, attrappe });
    const { a, b } = await lebendeInstanz(t, { db, sql, attrappe });
    await anrufAnlegen(sql, { id: "call_uebernahme_abmeldung", besitzer: a.kennung, rueckfrage: true });
    await a.instanz.stop();
    const stand = await bisErfuellt(async () => {
      const aktuell = await zeile(sql, "call_uebernahme_abmeldung");
      return aktuell.instanz === b.kennung && frageGeschlossen(aktuell) && aktuell;
    }, "B hat den Anruf uebernommen und die Rueckfrage geschlossen");
    assert.equal(stand.status, "active");
    assert.equal(attrappe.auflegen("CA_call_uebernahme_abmeldung"), 0);
  }),
);
