import assert from "node:assert/strict";
import { test } from "node:test";

import { E164, NUMMER_ID, OFFENER_KAUF, aufbau } from "./zwei-server-hilfen.js";

const ZEITGRENZE = { timeout: 60_000 };
const REFERENZ = `hermes-${NUMMER_ID}`;
const NUMMER = "SELECT status, provider_agent_phone_number_id AS registrierung, el_inbound_trunk_zugang_fp AS beleg FROM number";
const AUFTRAG = "SELECT status FROM provisioning_job";
const ANSPRUCH_ABGELAUFEN = "UPDATE number SET kauf_anspruch_bis = now() - interval '1 second'";
const NUMMER_FREIGEGEBEN = "UPDATE number SET status = 'released', e164 = NULL, provider_agent_phone_number_id = NULL";
const REGISTRIERUNG_SPERREN = `
  CREATE FUNCTION test_registrierung_sperre() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Testaufbau: gesperrt'; END $$;
  CREATE TRIGGER test_registrierung_sperre BEFORE UPDATE ON number
    FOR EACH ROW WHEN (NEW.provider_agent_phone_number_id IS NOT NULL) EXECUTE FUNCTION test_registrierung_sperre();`;
const REGISTRIERUNG_ZULASSEN = "DROP TRIGGER test_registrierung_sperre ON number";

async function offenerKauf(t) {
  const umgebung = await aufbau(t, { mitElevenlabs: true });
  await umgebung.anlegen(OFFENER_KAUF);
  return { ...umgebung, a: await umgebung.server(), b: await umgebung.server() };
}

async function kaufeAuf(server) {
  await server.ausloesen();
  await server.abarbeiten();
}

function haltepunkt() {
  const erreicht = Promise.withResolvers();
  const weiter = Promise.withResolvers();
  const anhalten = () => {
    erreicht.resolve();
    return weiter.promise;
  };
  return { anhalten, erreicht: erreicht.promise, weiter: weiter.resolve };
}

const nichtAnhalten = async () => {};

async function gekauftOhneRegistrierung({ b, telnyx, lesen }) {
  const [{ status, registrierung }] = await lesen(NUMMER);
  assert.deepEqual({ status, registrierung }, { status: "active", registrierung: null });
  assert.deepEqual(await lesen(AUFTRAG), [{ status: "done" }]);
  const antwort = await b.ausloesen();
  await b.abarbeiten();
  assert.equal(antwort.error, "already_provisioned", JSON.stringify(antwort));
  assert.deepEqual(telnyx.bestellungen, [REFERENZ], "die bezahlte Nummer wird nicht noch einmal bestellt");
}

test("Hat Server A gekauft und die Nummer bei ElevenLabs eingerichtet, liest Server B Registrierung und Beleg der Leitung ohne Nachladen", ZEITGRENZE, async (t) => {
  const { a, b, el } = await offenerKauf(t);

  await kaufeAuf(a);

  const [{ e164, providerAgentPhoneNumberId, elInboundTrunkZugangFp, elInboundTrunkBelegtAt }] = await b.nummern();
  assert.deepEqual([e164, providerAgentPhoneNumberId, elInboundTrunkZugangFp], [E164, "phnum_1", el.inboundTrunkSchreiber.zugangFp]);
  assert.ok(elInboundTrunkBelegtAt, "der Beleg hat einen Zeitpunkt");
});

test("Gelingen Kauf und Registrierung bei ElevenLabs, ist der Auftrag in der Warteschlange erfolgreich abgeschlossen und wird nicht wiederholt", ZEITGRENZE, async (t) => {
  const { a, lesen } = await offenerKauf(t);

  await kaufeAuf(a);

  assert.equal(a.gescheiterteAuftraege(), 0, "ein gelungener Kauf darf nicht als gescheitert zur Wiederholung zurueckgestellt werden");
  const [{ registrierung }] = await lesen(NUMMER);
  assert.equal(registrierung, "phnum_1");
  assert.deepEqual(await lesen(AUFTRAG), [{ status: "done" }]);
});

test("Lehnt ElevenLabs die Registrierung ab, bleibt die gekaufte Nummer aktiv, der Auftrag ist erledigt und es wird nicht noch einmal bestellt", ZEITGRENZE, async (t) => {
  const umgebung = await offenerKauf(t);
  umgebung.el.beiRegistrierung = async () => {
    throw new Error("ElevenLabs antwortet nicht");
  };

  await kaufeAuf(umgebung.a);

  await gekauftOhneRegistrierung(umgebung);
  assert.deepEqual(umgebung.el.leitungen, [], "ohne Registrierung gibt es keine Leitung einzurichten");
});

test("Laesst sich die Registrierung nicht speichern, bleibt die gekaufte Nummer aktiv, der Auftrag ist erledigt und es wird nicht noch einmal bestellt", ZEITGRENZE, async (t) => {
  const umgebung = await offenerKauf(t);
  await umgebung.ausfuehren(REGISTRIERUNG_SPERREN);

  await kaufeAuf(umgebung.a);

  await umgebung.ausfuehren(REGISTRIERUNG_ZULASSEN);
  await gekauftOhneRegistrierung(umgebung);
});

test("Laesst sich die Registrierung nicht speichern, richtet der Kauf die Leitung fuer eingehende Anrufe bei ElevenLabs trotzdem ein", ZEITGRENZE, async (t) => {
  const { a, el, ausfuehren } = await offenerKauf(t);
  await ausfuehren(REGISTRIERUNG_SPERREN);

  await kaufeAuf(a);

  assert.deepEqual(el.leitungen, ["phnum_1"], "sonst fehlt die Leitung der bezahlten Nummer still bis zum naechsten Serverstart");
});

test("Ist die Datenbank nach dem Kauf wieder erreichbar, holt der laufende Betrieb die nicht gespeicherte Registrierung nach, ohne neu zu bestellen", ZEITGRENZE, async (t) => {
  const { a, telnyx, lesen, ausfuehren } = await offenerKauf(t);
  await ausfuehren(REGISTRIERUNG_SPERREN);
  await kaufeAuf(a);
  await ausfuehren(REGISTRIERUNG_ZULASSEN);

  await a.weiterlaufen();

  const [{ status, registrierung }] = await lesen(NUMMER);
  assert.deepEqual({ status, registrierung }, { status: "active", registrierung: "phnum_1" }, "ohne Registrierung kann der Kunde mit seiner bezahlten Nummer nicht anrufen");
  assert.deepEqual(await lesen(AUFTRAG), [{ status: "done" }]);
  assert.deepEqual(telnyx.bestellungen, [REFERENZ]);
});

test("Registrieren zwei Server dieselbe Nummer, bleibt die zuerst gespeicherte Registrierung, und beide richten deren Leitung ein", ZEITGRENZE, async (t) => {
  const { a, b, el, telnyx, lesen, ausfuehren } = await offenerKauf(t);
  const bestellungVonA = haltepunkt();
  telnyx.nachAnnahme = bestellungVonA.anhalten;
  await a.ausloesen();
  await bestellungVonA.erreicht;
  await ausfuehren(ANSPRUCH_ABGELAUFEN);
  const registrierungVonB = haltepunkt();
  el.beiRegistrierung = registrierungVonB.anhalten;
  await b.ausloesen();
  await registrierungVonB.erreicht;
  el.beiRegistrierung = nichtAnhalten;

  bestellungVonA.weiter();
  await a.abarbeiten();
  assert.equal((await lesen(NUMMER))[0].registrierung, "phnum_1", "Aufbau: A hat zuerst gespeichert");
  registrierungVonB.weiter();
  await b.abarbeiten();

  assert.equal((await lesen(NUMMER))[0].registrierung, "phnum_1");
  assert.deepEqual(el.registrierungen, ["phnum_1", "phnum_2"], "Aufbau: bei ElevenLabs gibt es zwei");
  assert.deepEqual(el.leitungen, ["phnum_1", "phnum_1"], "Anrufe laufen ueber die gespeicherte Registrierung");
  assert.deepEqual(telnyx.bestellungen, [REFERENZ]);
});

test("Wird die Nummer freigegeben, waehrend der Kauf ihre Leitung einrichtet, bekommt sie keinen Beleg", ZEITGRENZE, async (t) => {
  const { a, el, lesen, ausfuehren } = await offenerKauf(t);
  el.beiLeitung = () => ausfuehren(NUMMER_FREIGEGEBEN);

  await kaufeAuf(a);

  assert.deepEqual(await lesen(NUMMER), [{ status: "released", registrierung: null, beleg: null }]);
});
