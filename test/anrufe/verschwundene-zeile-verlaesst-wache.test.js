import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { billThunk, hangUpAction, makeCallLifecycle } from "../../src/anrufe/eingang.ts";
import { fruehwarnung } from "../../src/routes/intern-anrufe-laufend.js";
import { cappedEndedAtMs, classifyCallTime } from "../../src/begriffe/eingang.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { andereInstanzSchreibtZuerst, lesenDesAnrufs } from "../gemeinsam/datenbank-stoerung.js";
import { neueAbrechnungsverfolgung } from "../helpers/abrechnungsverfolgung.js";
import { legeMandantAn, makePgStoreMitSperre, makePgTestStore, testdatenbankAlsRolleOhneSuperuser } from "../pg-helpers.js";
import { auflegenUeber } from "./auflegen-ueber-attrappe.js";

const MANDANT = "tenant_zeile_verschwindet";
const ANGENOMMEN = "2026-12-01T10:00:00.000Z";
const EINE_STUNDE_SPAETER_MS = Date.parse("2026-12-01T11:00:00.000Z");
const MANDANT_SETZEN_SQL = "SELECT set_config('app.current_tenant', $1, false)";

const zeileVerschwindetBeimSchreiben = (callId) => [
  `CREATE FUNCTION zeile_verschwindet() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$
    BEGIN DELETE FROM call WHERE id = OLD.id; RETURN NULL; END $$`,
  `CREATE TRIGGER zeile_verschwindet BEFORE UPDATE ON call FOR EACH ROW
    WHEN (OLD.id = '${callId}') EXECUTE FUNCTION zeile_verschwindet()`,
];

async function bewachterAnruf(id) {
  const { store, db } = await makePgTestStore();
  await legeMandantAn(store, MANDANT);
  await store.ensureTenant(MANDANT);
  await db.query(MANDANT_SETZEN_SQL, [MANDANT]);
  const call = store.createCall({
    id,
    direction: "outbound",
    from: "+4915112345678",
    to: "+4915199999999",
    goal: "Test",
    tenantId: MANDANT,
    provider: "telnyx",
  });
  call.answeredAt = ANGENOMMEN;
  await store.persistCall(id);
  return { store, db };
}

const SCHREIBEN = [
  { name: "markBilled", id: "call_verschwindet_abgerechnet", schreibe: (store, id) => store.markBilled(id) },
  {
    name: "recordWebhookAnchors",
    id: "call_verschwindet_anker",
    schreibe: (store, id) => store.recordWebhookAnchors(id, ["anker_nach_dem_loeschen"]),
  },
];

describe("Verschwindet die Zeile eines laufenden Anrufs beim Schreiben, verlässt er die Wache", () => {
  for (const { name, id, schreibe } of SCHREIBEN) {
    test(`${name}: das Schreiben endet ohne Fehler und der Anruf ist danach nicht mehr bewacht`, async () => {
      const { store, db } = await bewachterAnruf(id);
      assert.equal(store.anrufHierBewacht(id), true, "Vorbedingung: der bestätigt angelegte Anruf ist bewacht");
      for (const anweisung of zeileVerschwindetBeimSchreiben(id)) await db.exec(anweisung);

      await assert.doesNotReject(
        Promise.resolve(schreibe(store, id)).then(() => store.schreibvorgaengeAbwarten()),
        "ein Schreiben auf eine verschwundene Zeile fällt nicht mit Fehler aus",
      );

      assert.equal(
        store.anrufHierBewacht(id),
        false,
        "ein Anruf, dessen Zeile verschwunden ist, bleibt nicht auf der Wache",
      );
    });
  }
});

async function instanzMitAbgelaufenemAnruf(id) {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const store = makePgStoreMitSperre({ withClient: (fn) => fn(db) });
  await store.init();
  await legeMandantAn(db, MANDANT);
  const call = store.createCall({
    id,
    direction: "outbound",
    from: "+4915112345678",
    to: "+4915199999999",
    goal: "Test",
    tenantId: MANDANT,
    provider: "telnyx",
  });
  Object.assign(call, { answeredAt: ANGENOMMEN, twilioSid: "CA_geloescht_beim_beenden" });
  await store.persistCall(id);
  return { store, sql: (text) => db.query(text) };
}

const hoechstdauerWache = (store) =>
  makeCallLifecycle({
    store,
    config: withConfigNamespaces({ billing: {} }),
    finishCall: () => {},
    auflegen: auflegenUeber(() => ({ async endCall() {} })),
    terminateAndBillCall: neueAbrechnungsverfolgung().terminateAndBillCall,
    hangUpAction,
    billThunk,
    cappedEndedAtMs,
    classifyCallTime,
  });

test("Wird ein Anruf gelöscht, während Hermes ihn wegen der Höchstdauer beendet, meldet die Frühwarnung ihn nicht weiter als überfällig", async (t) => {
  const id = "call_geloescht_beim_beenden";
  const { store, sql } = await instanzMitAbgelaufenemAnruf(id);
  const call = await store.attachActiveCall(id);
  const ueberfaellig = () => fruehwarnung({ ...store, classifyCallTime }, EINE_STUNDE_SPAETER_MS).anrufeUeberHoechstdauer;
  assert.equal(ueberfaellig(), 1, "Vorbedingung: der bewachte Anruf ist über der Höchstdauer");
  const loeschung = await andereInstanzSchreibtZuerst(t, sql, { ...lesenDesAnrufs(id), schreibt: `DELETE FROM call WHERE id = '${id}'` });

  await hoechstdauerWache(store).terminateExpiredCall(call);

  assert.equal(await loeschung.treffer(), 1, "der Anruf wurde beim Beenden gelöscht");
  await loeschung.beheben();
  assert.equal(ueberfaellig(), 0);
});
