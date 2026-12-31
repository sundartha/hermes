import { test } from "node:test";
import assert from "node:assert/strict";
import { legeMandantAn, makePgTestStore } from "../pg-helpers.js";
import { bindungEinfuegen, nummerAendern, nummerEinfuegen } from "../helpers/nummern-in-datenbank.js";
import { runNummerntausch } from "../../src/nummern/eingang.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";

const TENANT_A = "t_tausch_a";
const TENANT_B = "t_tausch_b";
const ALT = { a: "+4915799990001", b: "+4915799990002" };
const NEU = "+12025550100";
const KAUFLAND = "US";

const NUMMER = { AKTIV: "active", BESTELLT: "provisioning", FEHLGESCHLAGEN: "failed" };

function konfiguration(abweichung = {}) {
  return withConfigNamespaces({
    provisioningEnabled: true,
    maxNumbersPerTenant: 1,
    paymentEnabled: true,
    ...abweichung,
  });
}

function attrappe({ bestellungScheitert = () => false } = {}) {
  const spur = { suchen: [], bestellungen: [], freigaben: [] };
  return {
    spur,
    async searchNumbers({ countryCode }) {
      spur.suchen.push(countryCode);
      return [{ e164: NEU }];
    },
    async bestellungenZurReferenz() {
      return [];
    },
    async orderNumber({ e164, customerReference }) {
      spur.bestellungen.push(customerReference);
      if (bestellungScheitert(spur.bestellungen.length)) throw new Error("Telnyx lehnt ab");
      return { e164, providerNumberId: `pnum_${spur.bestellungen.length}` };
    },
    async releaseNumber(providerNumberId) {
      spur.freigaben.push(providerNumberId);
    },
  };
}

function registrierung() {
  const aufrufe = [];
  return {
    aufrufe,
    async ensureRegistration({ e164, numberId }) {
      aufrufe.push({ e164, numberId });
      return { phoneNumberId: `phnum_${numberId}`, angelegt: true };
    },
  };
}

function logZeilen() {
  const zeilen = [];
  const logger = { log: (zeile) => zeilen.push(zeile), warn() {}, error() {} };
  return { logger, zeilen };
}

async function mandant(tenantId, e164 = null, nummer = {}) {
  const { store, db } = aktuellerSpeicher;
  if (!(await store.ensureTenant(tenantId))) await legeMandantAn(store, tenantId);
  if (e164)
    await nummerEinfuegen(db, {
      id: `num_${tenantId}`,
      tenantId,
      e164,
      status: NUMMER.AKTIV,
      providerNumberId: `pnum_alt_${tenantId}`,
      country: "DE",
      ...nummer,
    });
  await store.init();
}

const statusInDatenbank = ({ id, tenantId }, status) => nummerAendern(aktuellerSpeicher.db, { id, tenantId, status });

const lesbar = (eintraege) =>
  eintraege.map(({ tenantId, alt, neu, ergebnis }) => ({ tenantId, alt: alt.e164, neu: neu?.e164 ?? null, ergebnis }));

let aktuellerSpeicher = null;

async function neuerLauf() {
  aktuellerSpeicher = await makePgTestStore();
  return aktuellerSpeicher.store;
}

async function tausche(store, anbieter, optionen = {}) {
  const protokoll = logZeilen();
  const sipRegistrar = optionen.sipRegistrar ?? registrierung();
  const eintraege = await runNummerntausch({
    store,
    config: optionen.config ?? konfiguration(),
    numberProvisioning: () => anbieter,
    sipRegistrar,
    inboundTrunkSchreiber: null,
    logger: protokoll.logger,
  });
  return { ergebnisse: lesbar(eintraege), zeilen: protokoll.zeilen, sipRegistrar };
}

const nummernVon = async (tenantId) => (await aktuellerSpeicher.store.nummernbildVon(tenantId)).numbers;
const aktiveNummern = async (tenantId) =>
  (await nummernVon(tenantId)).filter((nummer) => nummer.tenantId === tenantId && nummer.status === NUMMER.AKTIV);
const alteNummer = async (tenantId) => (await nummernVon(tenantId)).find((nummer) => nummer.id === `num_${tenantId}`);
const ersatzNummern = async (tenantId) =>
  (await nummernVon(tenantId)).filter((nummer) => nummer.tenantId === tenantId && nummer.id !== `num_${tenantId}`);
const ohneTelnyxAnfrage = (anbieter) =>
  assert.deepEqual(anbieter.spur, { suchen: [], bestellungen: [], freigaben: [] });

test("Kriterium 5: Mandant mit +49-Nummer bekommt eine aktive +1-Nummer mit Registrierung, ohne Hold, und keine volle Rufnummer steht im Log", async () => {
  const store = await neuerLauf();
  await mandant(TENANT_A, ALT.a);
  const anbieter = attrappe();

  const { ergebnisse, zeilen, sipRegistrar } = await tausche(store, anbieter);

  const [ersatz] = await ersatzNummern(TENANT_A);
  assert.equal(ersatz.status, NUMMER.AKTIV);
  assert.ok(ersatz.e164.startsWith("+1"));
  assert.equal(ersatz.country, KAUFLAND);
  assert.equal(ersatz.providerAgentPhoneNumberId, `phnum_${ersatz.id}`);
  assert.deepEqual(sipRegistrar.aufrufe, [{ e164: ersatz.e164, numberId: ersatz.id }]);
  assert.deepEqual(anbieter.spur.suchen, [KAUFLAND]);
  assert.equal((await alteNummer(TENANT_A)).status, NUMMER.AKTIV, "alte Nummer bleibt aktiv");
  assert.deepEqual(ergebnisse, [{ tenantId: TENANT_A, alt: ALT.a, neu: NEU, ergebnis: "ersatz_aktiv" }]);
  const log = zeilen.join("\n");
  assert.match(log, /…0001/, "das Log nennt die alte Nummer gekürzt");
  assert.ok(!log.includes(ALT.a) && !log.includes(NEU), "keine volle Rufnummer im Log");
});

test("Kriterium 8: Kauf scheitert, alte Nummer bleibt, der naechste Mandant wird getauscht", async () => {
  const store = await neuerLauf();
  await mandant(TENANT_A, ALT.a);
  await mandant(TENANT_B, ALT.b);
  const anbieter = attrappe({ bestellungScheitert: (anzahl) => anzahl === 1 });

  const { ergebnisse } = await tausche(store, anbieter);

  assert.deepEqual(
    ergebnisse.map(({ tenantId, ergebnis }) => [tenantId, ergebnis]),
    [
      [TENANT_A, "kauf_fehlgeschlagen"],
      [TENANT_B, "ersatz_aktiv"],
    ],
  );
  assert.equal((await alteNummer(TENANT_A)).status, NUMMER.AKTIV);
  assert.equal((await aktiveNummern(TENANT_B)).length, 2);
});

for (const zustand of [NUMMER.BESTELLT, NUMMER.FEHLGESCHLAGEN]) {
  test(`Kriterium 8: Ersatz-Datensatz im Zustand ${zustand} wird mit demselben Bestellschluessel wieder aufgenommen`, async () => {
    const store = await neuerLauf();
    await mandant(TENANT_A, ALT.a);
    const anbieter = attrappe({ bestellungScheitert: (anzahl) => anzahl === 1 });
    await tausche(store, anbieter);
    const [ersatz] = await ersatzNummern(TENANT_A);
    await statusInDatenbank(ersatz, zustand);

    const { ergebnisse } = await tausche(store, anbieter);

    assert.equal((await ersatzNummern(TENANT_A)).length, 1, "kein zweiter Datensatz");
    assert.equal((await ersatzNummern(TENANT_A))[0].status, NUMMER.AKTIV);
    assert.deepEqual(anbieter.spur.bestellungen, [`hermes-${ersatz.id}`, `hermes-${ersatz.id}`]);
    assert.deepEqual(ergebnisse.map(({ ergebnis }) => ergebnis), ["ersatz_aktiv"]);
  });
}

test("Kriterium 11: ohne PROVISIONING_ENABLED nur dry_run, keine Anfrage, kein Datensatz", async () => {
  const store = await neuerLauf();
  await mandant(TENANT_A, ALT.a);
  const anbieter = attrappe();

  const { ergebnisse } = await tausche(store, anbieter, {
    config: konfiguration({ provisioningEnabled: false }),
  });

  ohneTelnyxAnfrage(anbieter);
  assert.deepEqual(ergebnisse.map(({ ergebnis }) => ergebnis), ["dry_run"]);
  assert.equal((await ersatzNummern(TENANT_A)).length, 0);
});

const KAPUTTE_REGISTRIERUNG = {
  aufrufe: [],
  async ensureRegistration() {
    throw new Error("ElevenLabs nicht erreichbar");
  },
};

test("Kriterium 9: der naechste Start holt die Registrierung nach und kauft nicht neu", async () => {
  const store = await neuerLauf();
  await mandant(TENANT_A, ALT.a);
  await tausche(store, attrappe(), { sipRegistrar: KAPUTTE_REGISTRIERUNG });
  const zweiterStart = attrappe();

  const { ergebnisse, sipRegistrar } = await tausche(store, zweiterStart);

  ohneTelnyxAnfrage(zweiterStart);
  const [ersatz] = await ersatzNummern(TENANT_A);
  assert.equal((await ersatzNummern(TENANT_A)).length, 1);
  assert.equal(ersatz.providerAgentPhoneNumberId, `phnum_${ersatz.id}`);
  assert.deepEqual(sipRegistrar.aufrufe, [{ e164: ersatz.e164, numberId: ersatz.id }]);
  assert.deepEqual(ergebnisse.map(({ ergebnis }) => ergebnis), ["ersatz_aktiv"]);
});

const NUMMER_FREIGEGEBEN = "released";
const EL_ID_ALT = "phnum_alt";

function auditSenke() {
  const eintraege = [];
  return {
    eintraege,
    async record(eintrag) {
      eintraege.push(eintrag);
    },
  };
}

async function tauscheMitFreigabe(store, anbieter, optionen = {}) {
  const protokoll = logZeilen();
  const sipRegistrar = optionen.sipRegistrar ?? registrierung();
  const audit = optionen.audit ?? auditSenke();
  const eintraege = await runNummerntausch({
    store,
    config: optionen.config ?? konfiguration(),
    numberProvisioning: () => anbieter,
    sipRegistrar: { ...sipRegistrar, async removeRegistration() {} },
    inboundTrunkSchreiber: null,
    audit,
    logger: protokoll.logger,
  });
  return { ergebnisse: lesbar(eintraege), audit };
}


test("Kriterium 13: Ersatz aktiv und registriert -> genau die alte numberId wird freigegeben, Ersatz bleibt aktiv", async () => {
  const store = await neuerLauf();
  await mandant(TENANT_A, ALT.a, { providerAgentPhoneNumberId: EL_ID_ALT });
  await mandant(TENANT_B, "+12025550188", { country: KAUFLAND });
  const anbieter = attrappe();

  const { ergebnisse, audit } = await tauscheMitFreigabe(store, anbieter);

  assert.deepEqual(anbieter.spur.freigaben, [`pnum_alt_${TENANT_A}`]);
  assert.equal((await alteNummer(TENANT_A)).status, NUMMER_FREIGEGEBEN);
  const [ersatz] = await ersatzNummern(TENANT_A);
  assert.equal(ersatz.status, NUMMER.AKTIV);
  assert.ok(ersatz.providerAgentPhoneNumberId);
  assert.deepEqual(ergebnisse.map(({ ergebnis }) => ergebnis), ["getauscht"]);
  assert.deepEqual(
    audit.eintraege.map((eintrag) => [eintrag.tenantId, eintrag.action]),
    [[TENANT_A, "did_released"]],
  );
  assert.equal((await aktiveNummern(TENANT_B)).length, 1, "fremde +1-Nummer bleibt unberuehrt");
});

test("Kriterium 13: scheitert die Freigabe, kauft der naechste Start nichts und versucht nur die Freigabe erneut", async () => {
  const store = await neuerLauf();
  await mandant(TENANT_A, ALT.a);
  const anbieter = attrappe();
  anbieter.releaseNumber = async (providerNumberId) => {
    anbieter.spur.freigaben.push(providerNumberId);
    throw new Error("Telnyx nicht erreichbar");
  };

  const { ergebnisse } = await tauscheMitFreigabe(store, anbieter);

  assert.deepEqual(ergebnisse.map(({ ergebnis }) => ergebnis), ["freigabe_fehlgeschlagen"]);
  assert.equal((await alteNummer(TENANT_A)).status, NUMMER.AKTIV);
  const zweiterStart = attrappe();

  const { ergebnisse: ergebnisseZwei } = await tauscheMitFreigabe(store, zweiterStart);

  assert.deepEqual(zweiterStart.spur, { suchen: [], bestellungen: [], freigaben: [`pnum_alt_${TENANT_A}`] });
  assert.deepEqual(ergebnisseZwei.map(({ ergebnis }) => ergebnis), ["getauscht"]);
  assert.equal((await alteNummer(TENANT_A)).status, NUMMER_FREIGEGEBEN);
  assert.equal((await ersatzNummern(TENANT_A)).length, 1);
});

test("Kriterium 13: ohne EL-Registrierung der Ersatznummer wird nichts freigegeben", async () => {
  const store = await neuerLauf();
  await mandant(TENANT_A, ALT.a);
  const anbieter = attrappe();

  const { ergebnisse, audit } = await tauscheMitFreigabe(store, anbieter, { sipRegistrar: KAPUTTE_REGISTRIERUNG });

  assert.deepEqual(ergebnisse.map(({ ergebnis }) => ergebnis), ["registrierung_fehlgeschlagen"]);
  assert.deepEqual(anbieter.spur.freigaben, []);
  assert.deepEqual(audit.eintraege, []);
  assert.equal((await alteNummer(TENANT_A)).status, NUMMER.AKTIV);
});

test("Kriterium 13: ein zweiter Start nach vollzogenem Tausch fragt Telnyx nichts und gibt nichts frei", async () => {
  const store = await neuerLauf();
  await mandant(TENANT_A, ALT.a);
  await tauscheMitFreigabe(store, attrappe());
  const zweiterStart = attrappe();

  const { ergebnisse } = await tauscheMitFreigabe(store, zweiterStart);

  ohneTelnyxAnfrage(zweiterStart);
  assert.deepEqual(ergebnisse, []);
});

const PLUS1_ALLEIN = "+12025550177";
const PLUS1_DANEBEN = "+12025550178";

test("Kriterium 10: getauscht wird nur für den Kunden mit Bedarf, nicht für fünf Nummern ohne Tauschbedarf oder Tauscherlaubnis", async () => {
  const store = await neuerLauf();
  await mandant("t_schon_plus1", PLUS1_ALLEIN, { country: KAUFLAND });
  await mandant("t_plus1_daneben", "+4915799990011");
  await mandant("t_plus1_daneben", PLUS1_DANEBEN, { id: "num_plus1_daneben", providerNumberId: "pnum_plus1_daneben", country: KAUFLAND });
  await mandant("t_ohne_anbieterkennung", "+4915799990012", { providerNumberId: null });
  await mandant("owner", "+4915799990013");
  await mandant("t_plattform", "+4915799990014");
  await bindungEinfuegen(aktuellerSpeicher.db, { id: "pnu_tausch", e164: "+4915799990014", purpose: "outbound_ani" });
  await mandant(TENANT_A, ALT.a);
  const anbieter = attrappe();

  const { ergebnisse, audit } = await tauscheMitFreigabe(store, anbieter);

  assert.deepEqual(ergebnisse, [{ tenantId: TENANT_A, alt: ALT.a, neu: NEU, ergebnis: "getauscht" }]);
  assert.deepEqual(anbieter.spur.suchen, [KAUFLAND]);
  assert.equal(anbieter.spur.bestellungen.length, 1);
  assert.deepEqual(anbieter.spur.freigaben, [`pnum_alt_${TENANT_A}`]);
  assert.deepEqual(audit.eintraege.map(({ tenantId, action }) => [tenantId, action]), [[TENANT_A, "did_released"]]);
});

test("Kriterium 8 mit Freigabe: scheitert der Kauf, nimmt der naechste Lauf denselben Bestellschluessel wieder auf und tauscht", async () => {
  const store = await neuerLauf();
  await mandant(TENANT_A, ALT.a);
  const anbieter = attrappe({ bestellungScheitert: (anzahl) => anzahl === 1 });

  const { ergebnisse: ersterLauf } = await tauscheMitFreigabe(store, anbieter);
  const { ergebnisse: zweiterLauf } = await tauscheMitFreigabe(store, anbieter);

  assert.deepEqual(ersterLauf.map(({ ergebnis }) => ergebnis), ["kauf_fehlgeschlagen"]);
  assert.deepEqual(zweiterLauf.map(({ ergebnis }) => ergebnis), ["getauscht"]);
  const [ersatz] = await ersatzNummern(TENANT_A);
  assert.deepEqual(anbieter.spur.bestellungen, [`hermes-${ersatz.id}`, `hermes-${ersatz.id}`]);
  assert.deepEqual(anbieter.spur.freigaben, [`pnum_alt_${TENANT_A}`]);
});

function anbieterMitScheiternderFreigabe() {
  const anbieter = attrappe();
  anbieter.releaseNumber = async (providerNumberId) => {
    anbieter.spur.freigaben.push(providerNumberId);
    throw new Error("Telnyx nicht erreichbar");
  };
  return anbieter;
}

test("Kriterium 13: ist die registrierte Ersatznummer nicht aktiv (released), wird die alte nicht freigegeben", async () => {
  const store = await neuerLauf();
  await mandant(TENANT_A, ALT.a);
  await tauscheMitFreigabe(store, anbieterMitScheiternderFreigabe());
  const [ersatz] = await ersatzNummern(TENANT_A);
  assert.ok(ersatz.providerAgentPhoneNumberId);
  await statusInDatenbank(ersatz, NUMMER_FREIGEGEBEN);
  const zweiterStart = attrappe();

  const { ergebnisse, audit } = await tauscheMitFreigabe(store, zweiterStart);

  assert.deepEqual(zweiterStart.spur, { suchen: [], bestellungen: [], freigaben: [] });
  assert.equal((await alteNummer(TENANT_A)).status, NUMMER.AKTIV);
  assert.deepEqual(audit.eintraege, []);
  assert.deepEqual(ergebnisse.map(({ ergebnis }) => ergebnis), ["manuell"]);
});
