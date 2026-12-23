import assert from "node:assert/strict";
import { test } from "node:test";

import { BESTELLSTATUS } from "../helpers/telnyx-bestellungen.js";
import { E164, NUMMER_ID, OFFENER_KAUF, aufbau } from "./zwei-server-hilfen.js";

const ZEITGRENZE = { timeout: 60_000 };
const ZWEITE_E164 = "+12025550168";
const REFERENZ = `hermes-${NUMMER_ID}`;
const EIN_DOLLAR = { currency: "USD", upfrontMicroCents: 100_000_000, monthlyMicroCents: 100_000_000 };
const ZWEI_DOLLAR = { ...EIN_DOLLAR, monthlyMicroCents: 200_000_000 };
const EIN_DOLLAR_IN_CENT = 92;
const ZWEI_DOLLAR_IN_CENT = 184;

const NUMMER = "SELECT status, e164, monthly_cost_cents AS preis FROM number";
const MIETEN = "SELECT number_id, cost_cents::int AS betrag FROM usage_event WHERE kind = 'number_month'";
const ANSPRUCH_ABGELAUFEN = "UPDATE number SET kauf_anspruch_bis = now() - interval '1 second'";
const PREIS_SPERREN = `
  CREATE FUNCTION test_preis_sperre() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Testaufbau: gesperrt'; END $$;
  CREATE TRIGGER test_preis_sperre BEFORE UPDATE ON number FOR EACH ROW WHEN (NEW.monthly_cost_cents IS NOT NULL) EXECUTE FUNCTION test_preis_sperre();`;
const PREIS_FREIGEBEN = "DROP TRIGGER test_preis_sperre ON number";

async function offenerKauf(t, angebote) {
  const umgebung = await aufbau(t, { mitMiete: true });
  await umgebung.anlegen(OFFENER_KAUF);
  umgebung.telnyx.angebote = angebote;
  return umgebung;
}

async function stirbtNachAnnahme(umgebung) {
  const { server, telnyx, ausfuehren } = umgebung;
  const angenommen = Promise.withResolvers();
  telnyx.nachAnnahme = () => {
    angenommen.resolve();
    return new Promise(() => {});
  };
  const a = await server();
  assert.equal((await a.ausloesen()).status, 200);
  await angenommen.promise;
  await ausfuehren(ANSPRUCH_ABGELAUFEN);
}

async function setztFort(server) {
  assert.equal((await server.ausloesen()).status, 200);
  await server.abarbeiten();
  await server.monatslauf();
}

const mieteUeber = (betrag) => [{ number_id: NUMMER_ID, betrag }];

test("Stirbt der Server nach der angenommenen Bestellung, aktiviert ein neu gestarteter die Nummer mit dem Monatspreis des Angebots und bucht genau eine Miete", ZEITGRENZE, async (t) => {
  const umgebung = await offenerKauf(t, [{ e164: E164, price: EIN_DOLLAR }]);
  await stirbtNachAnnahme(umgebung);

  await setztFort(await umgebung.server());

  assert.deepEqual(umgebung.telnyx.bestellungen, [REFERENZ], "der neue Server uebernimmt die Bestellung, statt noch einmal zu bestellen");
  assert.deepEqual(await umgebung.lesen(NUMMER), [{ status: "active", e164: E164, preis: EIN_DOLLAR_IN_CENT }]);
  assert.deepEqual(await umgebung.lesen(MIETEN), mieteUeber(EIN_DOLLAR_IN_CENT));
});

test("Bestaetigt der Anbieter die Bestellung erst spaeter, hat die Nummer trotzdem den Monatspreis des Angebots und genau eine Miete", ZEITGRENZE, async (t) => {
  const umgebung = await offenerKauf(t, [{ e164: E164, price: EIN_DOLLAR }]);
  const { telnyx } = umgebung;
  telnyx.nachAnnahme = async () => {
    telnyx.beiTelnyx[0].status = BESTELLSTATUS.OFFEN;
    throw Object.assign(new Error("Bestellung noch offen"), { bestellungOffen: true });
  };
  const a = await umgebung.server();
  assert.equal((await a.ausloesen()).status, 200);
  await a.abarbeiten();
  telnyx.beiTelnyx[0].status = BESTELLSTATUS.ERFOLG;

  await setztFort(await umgebung.server());

  assert.deepEqual(telnyx.bestellungen, [REFERENZ]);
  assert.deepEqual(await umgebung.lesen(NUMMER), [{ status: "active", e164: E164, preis: EIN_DOLLAR_IN_CENT }]);
  assert.deepEqual(await umgebung.lesen(MIETEN), mieteUeber(EIN_DOLLAR_IN_CENT));
});

test("Laesst sich der Monatspreis nicht schreiben, geht keine Bestellung an den Anbieter, und der naechste Anstoss kauft genau eine Nummer", ZEITGRENZE, async (t) => {
  const umgebung = await offenerKauf(t, [{ e164: E164, price: EIN_DOLLAR }]);
  const a = await umgebung.server();
  await umgebung.ausfuehren(PREIS_SPERREN);

  await a.ausloesen();
  await a.abarbeiten();

  assert.deepEqual(umgebung.telnyx.bestellungen, [], "ohne geschriebenen Preis wuerde nach einem Absturz nie Miete gebucht");
  assert.deepEqual(await umgebung.lesen(NUMMER), [{ status: "provisioning", e164: null, preis: null }]);
  await umgebung.ausfuehren(PREIS_FREIGEBEN);
  await setztFort(a);
  assert.deepEqual(umgebung.telnyx.bestellungen, [REFERENZ]);
  assert.deepEqual(await umgebung.lesen(NUMMER), [{ status: "active", e164: E164, preis: EIN_DOLLAR_IN_CENT }]);
  assert.deepEqual(await umgebung.lesen(MIETEN), mieteUeber(EIN_DOLLAR_IN_CENT));
});

const ZWEITE_ANGEBOTE = [
  ["mit eigenem Preis", { e164: ZWEITE_E164, price: ZWEI_DOLLAR }, ZWEI_DOLLAR_IN_CENT],
  ["ohne Preis", { e164: ZWEITE_E164 }, null],
];

for (const [art, zweites, preis] of ZWEITE_ANGEBOTE) {
  for (const abbruch of [false, true]) {
    test(`Erste Bestellung abgelehnt, zweites Angebot ${art} angenommen${abbruch ? ", danach stirbt der Server" : ""}: Preis und Miete richten sich nach dem zweiten Angebot`, ZEITGRENZE, async (t) => {
      const umgebung = await offenerKauf(t, [{ e164: E164, price: EIN_DOLLAR }, zweites]);
      umgebung.telnyx.lehntAb = [E164];
      if (abbruch) await stirbtNachAnnahme(umgebung);

      await setztFort(await umgebung.server());

      assert.deepEqual(umgebung.telnyx.bestellungen, [REFERENZ, REFERENZ], "eine abgelehnte und eine angenommene Bestellung");
      assert.deepEqual(await umgebung.lesen(NUMMER), [{ status: "active", e164: ZWEITE_E164, preis }]);
      assert.deepEqual(await umgebung.lesen(MIETEN), preis === null ? [] : mieteUeber(preis));
    });
  }
}
