import assert from "node:assert/strict";
import { test } from "node:test";

import { warteBis } from "../pg-helpers.js";
import { anrufAnlegen, beobachtung, EINMAL, frageGeschlossen, HOECHSTDAUER_GRUND, lebendeInstanz, mitDatenbank, neueInstanzMitKennung, schemaAnlegen, starteTelnyxAttrappe, zeile, ZEITGRENZE_MS } from "./hilfe-7305-uebernahme.js";

const FRIST_BIS_FALLIG_S = 5;

test("Hoechstdauer: B startet, waehrend A lebt und einen Anruf fuehrt; der Anruf endet einmal aufgelegt und einmal abgerechnet, B uebernimmt ihn nicht", { timeout: ZEITGRENZE_MS }, (t) =>
  mitDatenbank(t, async ({ db, sql }) => {
    const attrappe = await starteTelnyxAttrappe(t);
    const aenderungen = await schemaAnlegen(t, { db, attrappe });
    const a = await neueInstanzMitKennung(t, { db, sql, attrappe, aenderungen });
    await anrufAnlegen(sql, { id: "call_hd_lebend", besitzer: a.kennung, maxDauerS: FRIST_BIS_FALLIG_S });
    await neueInstanzMitKennung(t, { db, sql, attrappe, aenderungen });
    const ende = await warteBis(t, beobachtung({ aenderungen, attrappe }, a.instanz), async () => {
      const stand = await zeile(sql, "call_hd_lebend");
      return stand.status !== "active" && stand.billed_at !== null && stand;
    });
    assert.equal(ende.failure_reason, HOECHSTDAUER_GRUND);
    assert.notEqual(ende.billed_at, null);
    assert.equal(ende.instanz, a.kennung);
    assert.equal(attrappe.auflegen("CA_call_hd_lebend"), EINMAL);
  }),
);

test("Uebernahme: meldet sich A ab, nimmt B den aktiven Anruf von A und schliesst die offene Rueckfrage", { timeout: ZEITGRENZE_MS }, (t) =>
  mitDatenbank(t, async ({ db, sql }) => {
    const attrappe = await starteTelnyxAttrappe(t);
    const aenderungen = await schemaAnlegen(t, { db, attrappe });
    const { a, b } = await lebendeInstanz(t, { db, sql, attrappe, aenderungen });
    await anrufAnlegen(sql, { id: "call_uebernahme_abmeldung", besitzer: a.kennung, rueckfrage: true });
    await a.instanz.stop();
    const stand = await warteBis(t, beobachtung({ aenderungen, attrappe }, b.instanz), async () => {
      const aktuell = await zeile(sql, "call_uebernahme_abmeldung");
      return aktuell.instanz === b.kennung && frageGeschlossen(aktuell) && aktuell;
    });
    assert.equal(stand.status, "active");
    assert.equal(attrappe.auflegen("CA_call_uebernahme_abmeldung"), 0);
  }),
);
