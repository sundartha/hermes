import assert from "node:assert/strict";
import { test } from "node:test";

import { speicherBereiche } from "../../src/store/eingang.js";
import {
  SWEEP_FINGERABDRUCK,
  abweichendeLeitung,
  passendeLeitung,
  sweepeLeitungen,
} from "../gemeinsam/trunk-sweep-lauf.js";
import { makePgStore, testdatenbankAlsRolleOhneSuperuser } from "../pg-helpers.js";

const KUNDE = "t_beleg_kunde";
const NEUER_KUNDE = "t_beleg_neu";
const NUMMER = "num_beleg";
const E164 = "+493000008372";
const LEITUNG = "phnum_beleg";
const FRUEHER = "2026-12-01T08:00:00.123Z";
const JETZT = "2026-12-23T09:30:00.456Z";
const ANDERER_FINGERABDRUCK = "fp_vor_dem_wechsel";
const OHNE_BELEG = { zeitpunkt: null, fingerabdruck: null };

async function datenbank() {
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const runner = {
    withClient: (arbeit) => arbeit({ query: (text, werte) => db.query(text, werte), exec: (sql) => db.exec(sql) }),
  };
  const instanz = async () => {
    const store = makePgStore(runner);
    await store.init();
    return store;
  };
  const alsMandant = async (tenantId, sql, werte) => {
    const kontext = (wert) => db.query("SELECT set_config('app.current_tenant', $1, false)", [wert]);
    await kontext(tenantId);
    try {
      return (await db.query(sql, werte)).rows;
    } finally {
      await kontext("");
    }
  };
  await instanz();
  return {
    instanz,
    kundeAnlegen: (tenantId) => alsMandant(tenantId, "INSERT INTO tenant (id, status) VALUES ($1, 'active')", [tenantId]),
    nummerAnlegen: (tenantId) =>
      alsMandant(
        tenantId,
        `INSERT INTO number (id, tenant_id, e164, provider, status, provider_agent_phone_number_id)
         VALUES ($1, $2, $3, 'telnyx', 'active', $4)`,
        [NUMMER, tenantId, E164, LEITUNG],
      ),
    belegEintragen: ({ zeitpunkt, fingerabdruck }) =>
      alsMandant(
        KUNDE,
        "UPDATE number SET el_inbound_trunk_belegt_at = $2, el_inbound_trunk_zugang_fp = $3 WHERE id = $1",
        [NUMMER, zeitpunkt, fingerabdruck],
      ),
    freigeben: () => alsMandant(KUNDE, "UPDATE number SET status = 'released', e164 = NULL WHERE id = $1", [NUMMER]),
    nummerInDatenbank: async (tenantId = KUNDE) => {
      const [zeile] = await alsMandant(tenantId, "SELECT * FROM number WHERE id = $1", [NUMMER]);
      return {
        status: zeile.status,
        registrierung: zeile.provider_agent_phone_number_id,
        beleg: {
          zeitpunkt: zeile.el_inbound_trunk_belegt_at?.toISOString() ?? null,
          fingerabdruck: zeile.el_inbound_trunk_zugang_fp,
        },
      };
    },
  };
}

async function kundeMitNummerAufZweiInstanzen({ beleg = OHNE_BELEG } = {}) {
  const db = await datenbank();
  await db.kundeAnlegen(KUNDE);
  await db.nummerAnlegen(KUNDE);
  await db.belegEintragen(beleg);
  return { db, a: await db.instanz(), b: await db.instanz() };
}

const sweepe = (store, leitung) =>
  sweepeLeitungen({
    nummern: speicherBereiche(store).nummern,
    leitungen: { [LEITUNG]: leitung },
    jetztIso: JETZT,
  });

const passt = () => passendeLeitung(E164);
const weichtAb = () => abweichendeLeitung(E164);

async function belegBeimAnruf(store) {
  const nummer = await store.numberRecordByE164(E164);
  assert.equal(nummer?.id, NUMMER, "ein Anruf auf diese Rufnummer findet die Nummer");
  return {
    zeitpunkt: nummer.elInboundTrunkBelegtAt ?? null,
    fingerabdruck: nummer.elInboundTrunkZugangFp ?? null,
  };
}

const ohneFehler = ({ zeilen, gescheitert }) =>
  assert.equal(gescheitert, false, `der Sweep laeuft ohne Fehler durch: ${zeilen.join(" | ")}`);

for (const { fall, tenantId, vorDemStart } of [
  { fall: "eines Kunden, den A schon kennt", tenantId: KUNDE, vorDemStart: true },
  { fall: "eines Kunden, der selbst erst danach kam", tenantId: NEUER_KUNDE, vorDemStart: false },
]) {
  test(`Kam eine Nummer ${fall}, nach dem Start von A dazu und passt ihre Leitung, sieht B nach dem Sweep auf A beim naechsten Anruf den Beleg`, async () => {
    const db = await datenbank();
    if (vorDemStart) await db.kundeAnlegen(tenantId);
    const a = await db.instanz();
    const b = await db.instanz();
    if (!vorDemStart) await db.kundeAnlegen(tenantId);
    await db.nummerAnlegen(tenantId);

    const ergebnis = await sweepe(a, passt);

    assert.deepEqual(await belegBeimAnruf(b), { zeitpunkt: JETZT, fingerabdruck: SWEEP_FINGERABDRUCK });
    ohneFehler(ergebnis);
    assert.equal(await a.ensureTenant(tenantId), true);
  });
}

test("Steht der Beleg nur in der Datenbank und weicht die Leitung ab, ist er nach dem Sweep auf A fuer den naechsten Anruf auf B weg", async () => {
  const { db, a, b } = await kundeMitNummerAufZweiInstanzen();
  await db.belegEintragen({ zeitpunkt: FRUEHER, fingerabdruck: SWEEP_FINGERABDRUCK });
  assert.deepEqual(await belegBeimAnruf(b), { zeitpunkt: FRUEHER, fingerabdruck: SWEEP_FINGERABDRUCK });

  const ergebnis = await sweepe(a, weichtAb);

  assert.deepEqual(await belegBeimAnruf(b), OHNE_BELEG);
  assert.deepEqual((await db.nummerInDatenbank()).beleg, OHNE_BELEG);
  ohneFehler(ergebnis);
});

for (const { fall, beleg } of [
  { fall: "nur der Fingerabdruck", beleg: { zeitpunkt: null, fingerabdruck: SWEEP_FINGERABDRUCK } },
  { fall: "nur der Zeitpunkt", beleg: { zeitpunkt: FRUEHER, fingerabdruck: null } },
]) {
  test(`Weicht die Leitung ab und ist ${fall} gesetzt, sind danach beide Felder leer`, async () => {
    const { db, a } = await kundeMitNummerAufZweiInstanzen({ beleg });

    const ergebnis = await sweepe(a, weichtAb);

    assert.deepEqual((await db.nummerInDatenbank()).beleg, OHNE_BELEG);
    ohneFehler(ergebnis);
  });
}

test("Gibt eine andere Instanz die Nummer frei, waehrend der Sweep ihre Leitung abruft, bekommt die freigegebene Nummer keinen Beleg", async () => {
  const { db, a } = await kundeMitNummerAufZweiInstanzen();

  const ergebnis = await sweepe(a, async () => {
    await db.freigeben();
    return passt();
  });

  const nummer = await db.nummerInDatenbank();
  assert.equal(nummer.status, "released");
  assert.deepEqual(nummer.beleg, OHNE_BELEG);
  ohneFehler(ergebnis);
});

test("Bei gleichem Fingerabdruck bleibt der erste Zeitpunkt, auch wenn er nur in der Datenbank steht", async () => {
  const { db, a, b } = await kundeMitNummerAufZweiInstanzen();
  const erster = { zeitpunkt: FRUEHER, fingerabdruck: SWEEP_FINGERABDRUCK };
  await db.belegEintragen(erster);

  const ergebnis = await sweepe(a, passt);

  assert.deepEqual(await belegBeimAnruf(b), erster);
  ohneFehler(ergebnis);
});

test("Bei neuem Fingerabdruck werden Zeitpunkt und Fingerabdruck ersetzt", async () => {
  const { a, b } = await kundeMitNummerAufZweiInstanzen({
    beleg: { zeitpunkt: FRUEHER, fingerabdruck: ANDERER_FINGERABDRUCK },
  });

  const ergebnis = await sweepe(a, passt);

  assert.deepEqual(await belegBeimAnruf(b), { zeitpunkt: JETZT, fingerabdruck: SWEEP_FINGERABDRUCK });
  ohneFehler(ergebnis);
});
