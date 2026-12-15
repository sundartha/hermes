import assert from "node:assert/strict";
import { test } from "node:test";

import { warteBis } from "../pg-helpers.js";
import { beobachtung, EINMAL, frageGeschlossen, HOECHSTDAUER_GRUND, lebendeInstanz, mitDatenbank, neueInstanzMitKennung, anrufAnlegen, schemaAnlegen, starteTelnyxAttrappe, zeile, ZEITGRENZE_MS } from "./hilfe-7305-uebernahme.js";

const BUDGET_GRUND = "budget-exhausted";
const RUECKFRAGEN_GESCHLOSSEN = "[boot] verwaiste Rueckfragen geschlossen";
const BUDGET_UMGEBUNG = { DEFAULT_TENANT_BUDGET_CENTS: "100", VOICE_TARIFF_INBOUND_CENTS: "20" };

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

test("Kostendecke: liegt der Mandant ueber der Decke, beendet B den Anruf des ausgefallenen A mit dem Budget-Grund, einmal aufgelegt und einmal abgerechnet", { timeout: ZEITGRENZE_MS }, (t) =>
  mitDatenbank(t, async ({ db, sql }) => {
    const attrappe = await starteTelnyxAttrappe(t);
    const aenderungen = await schemaAnlegen(t, { db, attrappe });
    const { a, b } = await lebendeInstanz(t, { db, sql, attrappe, aenderungen, env: BUDGET_UMGEBUNG });
    await toteSofort(a.instanz);
    await anrufAnlegen(sql, { id: "call_budget_uebernahme", besitzer: a.kennung, laeuftSeitS: 600 });
    await sql.query(`UPDATE instanz_lebenszeichen SET gemeldet_um = now() - interval '40 seconds' WHERE kennung = $1`, [a.kennung]);
    const ende = await warteBis(t, beobachtung({ aenderungen, attrappe }, b.instanz), async () => {
      const aktuell = await zeile(sql, "call_budget_uebernahme");
      return aktuell.status !== "active" && aktuell.billed_at !== null && aktuell;
    });
    assert.equal(ende.failure_reason, BUDGET_GRUND);
    assert.notEqual(ende.billed_at, null);
    assert.equal(attrappe.auflegen("CA_call_budget_uebernahme"), EINMAL);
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
    await sql.query(`UPDATE call SET frist_hoechstdauer_at = now() WHERE id = $1`, ["call_uebernahme_zwei"]);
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
