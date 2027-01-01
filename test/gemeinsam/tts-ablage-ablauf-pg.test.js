import assert from "node:assert/strict";
import test from "node:test";

import { ladeSprachdienste } from "../../src/elevenlabs/registry.ts";
import { oeffneFassadeAufTestdatenbank } from "../pg-helpers.js";

const SATZ = { contentType: "audio/mpeg", bytes: Buffer.from([0xff, 0xfb, 0x90, 0x00]) };
const FRISTEN_AUFSCHREIBEN_SQL = `CREATE TABLE fristprobe (nr serial, ereignis text, anweisung text, sperre text);
  CREATE FUNCTION fristen_aufschreiben() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
  INSERT INTO fristprobe (ereignis, anweisung, sperre) VALUES (TG_OP, current_setting('statement_timeout'), current_setting('lock_timeout'));
  RETURN COALESCE(NEW, OLD); END $$;
  CREATE TRIGGER fristen_aufschreiben BEFORE INSERT OR DELETE ON tts_ablage FOR EACH ROW EXECUTE FUNCTION fristen_aufschreiben()`;

test("beim Ablegen und beim Abrufen eines gesprochenen Satzes gilt fuer jede Anweisung und jede Sperre der Datenbank eine Frist von 5 Sekunden", async () => {
  const { db } = await oeffneFassadeAufTestdatenbank();
  const { ttsAblage } = await ladeSprachdienste();
  await db.exec(FRISTEN_AUFSCHREIBEN_SQL);

  const { fertig } = await ttsAblage.ablegen("token-frist", SATZ);
  assert.equal(await fertig, true, "der Satz ist abgelegt");
  const geholt = await ttsAblage.holen("token-frist");

  assert.deepEqual(geholt?.bytes, SATZ.bytes, "der Satz ist abgerufen");
  const { rows } = await db.query("SELECT ereignis, anweisung, sperre FROM fristprobe ORDER BY nr");
  assert.deepEqual(rows, [
    { ereignis: "INSERT", anweisung: "5s", sperre: "5s" },
    { ereignis: "DELETE", anweisung: "5s", sperre: "5s" },
  ]);
});
