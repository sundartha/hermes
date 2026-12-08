import assert from "node:assert/strict";
import { test } from "node:test";

import { anrufAnlegen, bisErfuellt, frageGeschlossen, lebendeInstanz, mitDatenbank, neueInstanzMitKennung, schemaAnlegen, starteTelnyxAttrappe, zeile, ZEITGRENZE_MS } from "./hilfe-7305-uebernahme.js";

test("Uebernahme: ist das Lebenszeichen nicht lesbar, nimmt B im Takt jeden aktiven Anruf, der nicht ihr eigener ist", { timeout: ZEITGRENZE_MS }, (t) =>
  mitDatenbank(t, async ({ db, sql }) => {
    const attrappe = await starteTelnyxAttrappe(t);
    await schemaAnlegen(t, { db, attrappe });
    const { a, b } = await lebendeInstanz(t, { db, sql, attrappe });
    await anrufAnlegen(sql, { id: "call_uebernahme_unlesbar", besitzer: a.kennung, rueckfrage: true });
    await sql.query(`REVOKE SELECT ON instanz_lebenszeichen FROM ${db.rolle}`);
    const stand = await bisErfuellt(async () => {
      const aktuell = await zeile(sql, "call_uebernahme_unlesbar");
      return aktuell.instanz === b.kennung && frageGeschlossen(aktuell) && aktuell;
    }, "B hat den fremden Anruf uebernommen");
    assert.equal(stand.status, "active");
  }),
);

test("Uebernahme: B nimmt einen Anruf ohne Besitzer, laesst den eigenen und den beendeten Anruf eines Ausgefallenen unangetastet", { timeout: ZEITGRENZE_MS }, (t) =>
  mitDatenbank(t, async ({ db, sql }) => {
    const attrappe = await starteTelnyxAttrappe(t);
    await schemaAnlegen(t, { db, attrappe });
    const b = await neueInstanzMitKennung(t, { db, sql, attrappe });
    await anrufAnlegen(sql, { id: "call_ohne_besitzer", besitzer: null, rueckfrage: true });
    await anrufAnlegen(sql, { id: "call_ohne_besitzer_ohne_frage", besitzer: null });
    await anrufAnlegen(sql, { id: "call_eigener", besitzer: b.kennung, rueckfrage: true });
    await anrufAnlegen(sql, { id: "call_beendet", besitzer: "weg-host:00000000-0000-4000-8000-000000000009", rueckfrage: true });
    await sql.query(`UPDATE call SET status = 'completed' WHERE id = 'call_beendet'`);
    await bisErfuellt(async () => {
      const aktuell = await zeile(sql, "call_ohne_besitzer");
      return aktuell.instanz === b.kennung && frageGeschlossen(aktuell);
    }, "B hat den Anruf ohne Besitzer uebernommen und seine Rueckfrage geschlossen");
    assert.equal((await zeile(sql, "call_ohne_besitzer_ohne_frage")).instanz, b.kennung);
    await bisErfuellt(async () => /\[boot\] verwaiste Rueckfragen geschlossen: 1 Anrufe/.test(b.instanz.stdout), "B meldet die geschlossene verwaiste Rueckfrage im Log");
    assert.match(b.instanz.stdout, /\[boot\] verwaiste Rueckfragen geschlossen: 1 Anrufe/);
    const eigener = await zeile(sql, "call_eigener");
    assert.equal(frageGeschlossen(eigener), false, "die eigene Rueckfrage bleibt offen");
    const beendet = await zeile(sql, "call_beendet");
    assert.equal(beendet.instanz, "weg-host:00000000-0000-4000-8000-000000000009");
    assert.equal(frageGeschlossen(beendet), false);
  }),
);
