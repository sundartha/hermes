import assert from "node:assert/strict";
import { test } from "node:test";

import { oeffneFassadeAufPglite } from "../pg-helpers.js";

const KENNUNG = /^.+:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

test("Lebenszeichen: unter dem Postgres-Speicher lebt die eigene Instanz ab dem Takt-Start, der Takt laesst sich stoppen und abmelden", async () => {
  const { speicher } = await oeffneFassadeAufPglite();
  const vorher = await speicher.besitzLage();
  assert.match(vorher.eigene, KENNUNG);
  assert.deepEqual(vorher.lebende, []);
  const takt = await speicher.starteInstanzTakt();
  assert.equal(typeof takt.stoppen, "function");
  assert.equal(typeof takt.abmelden, "function");
  assert.deepEqual((await speicher.besitzLage()).lebende, [vorher.eigene]);
  assert.equal(await takt.stoppen(), undefined);
  assert.equal(await takt.abmelden(), undefined);
  assert.deepEqual((await speicher.besitzLage()).lebende, []);
});
