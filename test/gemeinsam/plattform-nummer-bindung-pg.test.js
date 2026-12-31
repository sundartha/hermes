import { test } from "node:test";
import assert from "node:assert/strict";
import { NUMBER_STATUS } from "../../src/begriffe/nummern.ts";
import { PROVIDER, PLATFORM_NUMBER_PURPOSE } from "../../src/begriffe/nummern-vergabe.ts";
import { speicherBereiche } from "../../src/store/eingang.js";
import { legeNummernAn, makePgTestStore } from "../pg-helpers.js";

const KUNDE = "t1";
const DATENBANKFEHLER_NUMMER_IN_BENUTZUNG = "P0001";
const APP_ROLLE = "app_user";

const { store, db } = await makePgTestStore();
await db.exec(`CREATE ROLE ${APP_ROLLE} NOLOGIN NOSUPERUSER NOBYPASSRLS;
  GRANT SELECT, UPDATE ON number TO ${APP_ROLLE};
  GRANT SELECT ON platform_number_use TO ${APP_ROLLE};`);
await db.query("INSERT INTO tenant (id, status) VALUES ('t_anderer', 'active')");

const betreiberBenutzt = (e164, tenantId = null) =>
  store.plattformBindungenAbgleichen([{ e164, purpose: "outbound_ani", provider: PROVIDER.TELNYX, tenantId, note: null }]);

const legeKundennummerAn = ({ id, e164, status = NUMBER_STATUS.ACTIVE }) =>
  legeNummernAn(db, { numbers: [{ id, tenantId: KUNDE, e164, provider: PROVIDER.TELNYX, status, providerNumberId: `ext_${id}` }] });

async function statusVon(id) {
  const { rows } = await db.query("SELECT status FROM number WHERE id = $1", [id]);
  return rows[0].status;
}

async function alsKundeOhneSuperuser(arbeit) {
  await db.query(`SET ROLE ${APP_ROLLE}`);
  await db.query("SELECT set_config('app.current_tenant', $1, false)", [KUNDE]);
  try {
    return await arbeit();
  } finally {
    await db.query("RESET ROLE");
  }
}

for (const { neuerStatus, id, e164, bindungGehoert, wem } of [
  { neuerStatus: "released", id: "n1", e164: "+4915112345601", bindungGehoert: null, wem: "keinem Kunden" },
  { neuerStatus: "suspended", id: "n11", e164: "+4915112345611", bindungGehoert: "t_anderer", wem: "einem anderen Kunden" },
]) {
  test(`Eine Nummer, die der Betreiber noch benutzt, lässt sich weder freigeben noch sperren: ${neuerStatus}, die Bindung gehört ${wem}`, async () => {
    await legeKundennummerAn({ id, e164 });
    await betreiberBenutzt(e164, bindungGehoert);

    const setzen = alsKundeOhneSuperuser(() => db.query("UPDATE number SET status = $2 WHERE id = $1", [id, neuerStatus]));

    await assert.rejects(setzen, { code: DATENBANKFEHLER_NUMMER_IN_BENUTZUNG });
    assert.equal(await statusVon(id), "active");
  });
}

test("Eine Nummer, die der Betreiber nicht benutzt, lässt sich freigeben", async () => {
  await legeKundennummerAn({ id: "n2", e164: "+4915112345602" });

  await db.query("UPDATE number SET status = 'released' WHERE id = 'n2'");
  assert.equal(await statusVon("n2"), "released");
});

test("Eine schon freigegebene Nummer, die der Betreiber benutzt, lässt sich mit unverändertem Status weiter speichern", async () => {
  await legeKundennummerAn({ id: "n3", e164: "+4915112345603", status: NUMBER_STATUS.RELEASED });
  await betreiberBenutzt("+4915112345603");

  await assert.doesNotReject(db.query("UPDATE number SET status = 'released' WHERE id = 'n3'"));
});

test("Wird die Nummernzeile eines Kunden gelöscht, gilt die Nummer weiter als vom Betreiber benutzt", async () => {
  await legeKundennummerAn({ id: "n4", e164: "+4915112345604" });
  await betreiberBenutzt("+4915112345604");

  await db.query("DELETE FROM number WHERE id = 'n4'");

  assert.deepEqual((await db.query("SELECT id FROM number WHERE id = 'n4'")).rows, []);
  const offene = (await store.plattformBindungenLesen()).filter((eintrag) => eintrag.releasedAt === null);
  assert.ok(offene.some((eintrag) => eintrag.e164 === "+4915112345604"), "die Bindung ist mit der Nummernzeile verschwunden");
});

test("Gibt Hermes eine Nummer frei, deren Bindung demselben Kunden gehört, wird auch die Bindung geschlossen", async () => {
  await legeKundennummerAn({ id: "n5", e164: "+4915112345605" });
  await betreiberBenutzt("+4915112345605", KUNDE);

  const nummer = (await store.nummernbildVon(KUNDE)).numbers.find((eintrag) => eintrag.id === "n5");
  await speicherBereiche(store).nummern.nummerFreigeben(nummer);

  assert.deepEqual((await db.query("SELECT status, e164 FROM number WHERE id = 'n5'")).rows, [{ status: "released", e164: null }]);
  const [bindung] = (await db.query("SELECT released_at FROM platform_number_use WHERE e164 = '+4915112345605'")).rows;
  assert.ok(bindung.released_at, "die Bindung ist noch offen");
});

test("Der Betreiber kann dieselbe Nummer zugleich als Absender für Anrufe und für SMS benutzen", async () => {
  const zwecke = Object.values(PLATFORM_NUMBER_PURPOSE);
  await store.plattformBindungenAbgleichen(
    zwecke.map((purpose) => ({ e164: "+15005550006", purpose, provider: PROVIDER.TELNYX, tenantId: null, note: purpose })),
  );

  const { rows } = await db.query("SELECT purpose FROM platform_number_use WHERE released_at IS NULL AND e164 = '+15005550006'");
  assert.deepEqual(rows.map((zeile) => zeile.purpose).sort(), [...zwecke].sort());
});
