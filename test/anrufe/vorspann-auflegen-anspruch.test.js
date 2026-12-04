import assert from "node:assert/strict";
import { test } from "node:test";

import { pgSpeicherUmgebung } from "../gemeinsam/pg-start-umgebung.js";
import { oeffneSpeicherAn } from "../gemeinsam/speicher-oeffnen.js";

const TTL_MS = 120_000;
const MANDANT = "t_anspruch";

Object.assign(process.env, pgSpeicherUmgebung("postgres://attrappe.invalid/hermes"));
const { pgliteAlsRolleOhneSuperuser } = await import("../pg-helpers.js");
const { poolAufPglite } = await import("../abrechnung/server-mit-testdatenbank.js");
const db = await pgliteAlsRolleOhneSuperuser();
poolAufPglite(db);
const { vorspannZustand } = await import("../../src/store.js").then(oeffneSpeicherAn);
await db.query("SELECT set_config('app.current_tenant', $1, false)", [MANDANT]);
await db.query("INSERT INTO tenant (id, status, idp_subject) VALUES ($1, 'active', $1)", [MANDANT]);

test("6759 K11: Zwei gleichzeitige Aufrufe fuer dasselbe Bein: genau einer beansprucht das Auflegen, das Bein steht danach einmal in aufgelegt", async () => {
  const ref = { tenantId: MANDANT, callId: "call_gleichzeitig" };
  await vorspannZustand.anlegen({ ...ref, token: "tok", text: "Satz", ttlMs: TTL_MS });
  const ergebnisse = await Promise.all([
    vorspannZustand.legeAufgelegtAn({ ...ref, bein: "a" }),
    vorspannZustand.legeAufgelegtAn({ ...ref, bein: "a" }),
  ]);
  assert.deepEqual([...ergebnisse].sort(), [false, true]);
  assert.deepEqual((await vorspannZustand.lade(ref)).aufgelegt, ["a"]);
});

test("6759 K11: legeAufgelegtAn meldet nur dem ersten Aufruf je Bein, dass er das Bein eingetragen hat", async () => {
  const ref = { tenantId: MANDANT, callId: "call_anspruch" };
  await vorspannZustand.anlegen({ ...ref, token: "tok", text: "Satz", ttlMs: TTL_MS });
  assert.equal(await vorspannZustand.legeAufgelegtAn({ ...ref, bein: "a" }), true);
  assert.equal(await vorspannZustand.legeAufgelegtAn({ ...ref, bein: "a" }), false);
  assert.equal(await vorspannZustand.legeAufgelegtAn({ ...ref, bein: "b" }), true);
  await vorspannZustand.nimmAufgelegtWeg({ ...ref, bein: "a" });
  assert.equal(await vorspannZustand.legeAufgelegtAn({ ...ref, bein: "a" }), true);
  await vorspannZustand.loesche(ref);
  assert.equal(await vorspannZustand.legeAufgelegtAn({ ...ref, bein: "a" }), false);
});
