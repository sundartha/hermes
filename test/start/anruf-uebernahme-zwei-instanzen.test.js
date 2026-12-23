import assert from "node:assert/strict";
import { test } from "node:test";

import { warteBis } from "../pg-helpers.js";
import { setzeFrist } from "../gemeinsam/frist-setzen.js";
import { beobachtung, EINMAL, frageGeschlossen, HOECHSTDAUER_GRUND, lebendeInstanz, mitDatenbank, neueInstanzMitKennung, anrufAnlegen, schemaAnlegen, starteTelnyxAttrappe, zeile, ZEITGRENZE_MS } from "./hilfe-7305-uebernahme.js";

const RUECKFRAGEN_GESCHLOSSEN = "[boot] verwaiste Rueckfragen geschlossen";

async function toteSofort(instanz) {
  const weg = new Promise((fertig) => instanz.child.once("exit", fertig));
  instanz.child.kill("SIGKILL");
  await weg;
}

test("Uebernahme: B nimmt den Anruf des mit SIGKILL beendeten A im laufenden Takt, schliesst die Rueckfrage und beendet ihn zur Hoechstdauer genau einmal", { timeout: ZEITGRENZE_MS }, (t) =>
  mitDatenbank(t, async ({ db, sql }) => {
    const attrappe = await starteTelnyxAttrappe(t);
    const aenderungen = await schemaAnlegen(t, { db, attrappe });
    const { a, b } = await lebendeInstanz(t, { db, sql, attrappe, aenderungen });
    await anrufAnlegen(sql, { id: "call_uebernahme_kill", besitzer: a.kennung, maxDauerS: 600, laeuftSeitS: 570, rueckfrage: true });
    await toteSofort(a.instanz);
    await sql.query(`UPDATE instanz_lebenszeichen SET gemeldet_um = now() - interval '40 seconds' WHERE kennung = $1`, [a.kennung]);
    await warteBis(t, beobachtung({ aenderungen, attrappe }, b.instanz), async () => (await zeile(sql, "call_uebernahme_kill")).instanz === b.kennung);
    const ende = await warteBis(t, beobachtung({ aenderungen, attrappe }, b.instanz), async () => {
      const aktuell = await zeile(sql, "call_uebernahme_kill");
      return aktuell.status !== "active" && aktuell.billed_at !== null && aktuell;
    });
    assert.equal(ende.failure_reason, HOECHSTDAUER_GRUND);
    assert.equal(ende.instanz, b.kennung);
    assert.equal(frageGeschlossen(ende), true);
    assert.notEqual(ende.billed_at, null);
    assert.equal(attrappe.auflegen("CA_call_uebernahme_kill"), EINMAL);
  }),
);

test("Uebernahme: laufen B und C, wenn A ausfaellt, traegt sich genau eine als Besitzer ein; der Anruf endet einmal aufgelegt und einmal abgerechnet", { timeout: ZEITGRENZE_MS }, (t) =>
  mitDatenbank(t, async ({ db, sql }) => {
    const attrappe = await starteTelnyxAttrappe(t);
    const aenderungen = await schemaAnlegen(t, { db, attrappe });
    const { a, b } = await lebendeInstanz(t, { db, sql, attrappe, aenderungen });
    const c = await neueInstanzMitKennung(t, { db, sql, attrappe, aenderungen });
    await anrufAnlegen(sql, { id: "call_uebernahme_zwei", besitzer: a.kennung, rueckfrage: true });
    await toteSofort(a.instanz);
    await sql.query(`UPDATE instanz_lebenszeichen SET gemeldet_um = now() - interval '40 seconds' WHERE kennung = $1`, [a.kennung]);
    const stand = await warteBis(t, beobachtung({ aenderungen, attrappe }, b.instanz), async () => {
      const aktuell = await zeile(sql, "call_uebernahme_zwei");
      return aktuell.instanz !== a.kennung && frageGeschlossen(aktuell) && aktuell;
    });
    assert.ok([b.kennung, c.kennung].includes(stand.instanz), stand.instanz);
    await setzeFrist((text, werte) => sql.query(text, werte), { callId: "call_uebernahme_zwei", art: "hoechstdauer", inZeit: "0 seconds" });
    const ende = await warteBis(t, beobachtung({ aenderungen, attrappe }, b.instanz), async () => {
      const aktuell = await zeile(sql, "call_uebernahme_zwei");
      return aktuell.status !== "active" && aktuell.billed_at !== null && aktuell;
    });
    assert.equal(ende.instanz, stand.instanz);
    assert.notEqual(ende.billed_at, null);
    assert.equal(attrappe.auflegen("CA_call_uebernahme_zwei"), EINMAL);
    const geschlossen = [b, c].filter((lebende) => lebende.instanz.stdout.includes(RUECKFRAGEN_GESCHLOSSEN));
    assert.equal(geschlossen.length, EINMAL);
  }),
);
