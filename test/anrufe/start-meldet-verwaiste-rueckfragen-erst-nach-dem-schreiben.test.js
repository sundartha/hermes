import assert from "node:assert/strict";
import { test } from "node:test";

import { FREMDER_ANRUF, LESEN_VOR_DEN_RUECKFRAGEN, MANDANT, startMitDatenbank } from "./2973-h7b-start-helfer.js";

const BOOT_MELDUNG = "[boot] verwaiste Rueckfragen geschlossen:";
const ZEILE_IM_MOMENT_DER_MELDUNG_SQL = `SELECT set_config('app.current_tenant', '${MANDANT}', false);
  SELECT consults FROM call WHERE id = '${FREMDER_ANRUF}'`;

test("6759 Boot: eine noch lebende Rueckfrage eines Anrufs, den nur die Datenbank kennt, steht verfallen und verwaist auf der Zeile, bevor der Start 1 Anruf mit 1 freigegebenem Kontingent meldet", async () => {
  let zeileBeiDerMeldung = null;
  const beiMeldung = (text, db) => {
    if (text.startsWith(BOOT_MELDUNG)) zeileBeiDerMeldung = db.exec(ZEILE_IM_MOMENT_DER_MELDUNG_SQL);
  };

  const { fehler, meldungen } = await startMitDatenbank(Infinity, LESEN_VOR_DEN_RUECKFRAGEN + 1, { rueckfrageImGespraech: true, beiMeldung });

  assert.equal(fehler, undefined);
  assert.ok(
    meldungen.includes(`${BOOT_MELDUNG} 1 Anrufe, 1 mit freigegebenem Kontingent`),
    `der Start zaehlt die lebende Rueckfrage als freigegebenes Kontingent:\n${meldungen.join("\n")}`,
  );
  assert.ok(zeileBeiDerMeldung, "der Start meldet die geschlossenen verwaisten Rueckfragen");
  const { rows } = (await zeileBeiDerMeldung).at(-1);
  const [rueckfrage] = rows[0].consults;
  assert.equal(rueckfrage.status, "expired", "die verwaiste Rueckfrage steht schon verfallen auf der Zeile, wenn der Start sie meldet");
  assert.ok(rueckfrage.orphanedAt, "die Marke orphanedAt steht schon auf der Zeile, wenn der Start die Rueckfrage meldet");
});
