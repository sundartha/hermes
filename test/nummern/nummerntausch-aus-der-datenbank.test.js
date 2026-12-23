import assert from "node:assert/strict";
import { test } from "node:test";

import { kundenreferenz } from "../../src/begriffe/nummern-vergabe.ts";
import { runNummerntausch, starteNummerntausch } from "../../src/nummern/eingang.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { nummerEinfuegen, tauschspurEinfuegen } from "../helpers/nummern-in-datenbank.js";
import { makePgStoreMitSperre, makePgTestStore } from "../pg-helpers.js";

const GRENZE = { timeout: 20_000 };
const KUNDE = "t_tausch_db";
const ANDERER_KUNDE = "t_tausch_db_anderer";
const NEUER_KUNDE = "t_tausch_db_neu";
const BETREIBER = "owner";
const ALT_ID = "num_tausch_db_alt";
const ERSATZ_ID = "num_tausch_db_ersatz";
const ALT_E164 = "+4915799990077";
const ERSATZ_E164 = "+12025550177";
const ERSATZ_E164_VON_A = "+12025550199";
const ANGELEGT_AM = "2026-12-01T10:00:00.000Z";
const VIEL_PLATZ = 50;
const DREI_PLAETZE = 3;
const KANDIDATEN_GEFUNDEN = "[kundennummern]";

const MANDANT_SETZEN = "SELECT set_config('app.current_tenant', $1, false)";
const KUNDE_ANLEGEN = "INSERT INTO tenant (id, status) VALUES ($1, 'active')";
const KUNDE_ANLEGEN_FALLS_NEU = `${KUNDE_ANLEGEN} ON CONFLICT DO NOTHING`;
const KUNDE_SPERREN = "UPDATE tenant SET abo_zustand = 'beendet', status = 'suspended', suspended_at = now(), stand = stand + 1 WHERE id = $1";
const NUMMERN_DES_KUNDEN = "SELECT id, status, e164 FROM number WHERE tenant_id = $1 ORDER BY id";
const SPUREN_DES_KUNDEN = "SELECT number_id, attempts FROM provisioning_job WHERE tenant_id = $1 AND kind = 'number_swap' ORDER BY id";
const FREIGEBEN = "UPDATE number SET status = 'released' WHERE id = $1";
const ERSATZ_AKTIVIEREN = "UPDATE number SET status = 'active', e164 = $2, provider_number_id = 'pn_ersatz_a', provider_agent_phone_number_id = 'phnum_ersatz_a' WHERE id = $1";
const ANSPRUCH_SETZEN = "UPDATE number SET kauf_lauf = 'lauf_server_a', kauf_anspruch_bis = now() + make_interval(secs => $2) WHERE id = $1";
const NUMMERN_LESEN = /^\s*SELECT[\s\S]*\bFROM\s+(number|nummern_aller_mandanten)\b/i;

const konfiguration = (maxNumbers = VIEL_PLATZ) =>
  withConfigNamespaces({ provisioningEnabled: true, maxNumbers, maxNumbersPerTenant: 1, paymentEnabled: true });

function anbieter() {
  const spur = { anfragen: 0, bestellungen: [] };
  const provisioner = {
    async searchNumbers() {
      spur.anfragen += 1;
      await new Promise((weiter) => setImmediate(weiter));
      return [{ e164: ERSATZ_E164 }];
    },
    async bestellungenZurReferenz() {
      spur.anfragen += 1;
      return [];
    },
    async orderNumber({ e164, customerReference }) {
      spur.anfragen += 1;
      spur.bestellungen.push(customerReference);
      return { e164, providerNumberId: `pn_${customerReference}` };
    },
    async releaseNumber() {
      spur.anfragen += 1;
    },
  };
  return { spur, provisioner };
}

const registrierer = {
  async ensureRegistration({ numberId }) {
    return { phoneNumberId: `phnum_${numberId}`, angelegt: true };
  },
};

const warteschlangen = new WeakMap();

function transaktionenDerServerNichtVerschraenken(runner, arbeit) {
  const lauf = (warteschlangen.get(runner) ?? Promise.resolve()).then(arbeit);
  warteschlangen.set(runner, lauf.catch(() => {}));
  return lauf;
}

function gestoerterLaeufer(runner) {
  const stoerung = { alles: false, nummernLesen: false, kandidatenGefunden: false, nachKandidaten: null, kunde: null, nachGescheitertemErsatzGelesen: null };
  const eingreifenNachGescheitertemErsatz = async (antwort) => {
    const eingriff = stoerung.kandidatenGefunden ? stoerung.nachGescheitertemErsatzGelesen : null;
    if (!eingriff || !antwort.rows?.some((zeile) => zeile.id === ERSATZ_ID && zeile.status === "failed")) return;
    stoerung.nachGescheitertemErsatzGelesen = null;
    await eingriff();
  };
  const laeufer = {
    withClient: (arbeit) =>
      transaktionenDerServerNichtVerschraenken(runner, () =>
        runner.withClient((client) =>
        arbeit({
          ...client,
          query: async (text, werte) => {
            if (text.trim() === "BEGIN" && stoerung.kandidatenGefunden && stoerung.nachKandidaten) {
              const eingriff = stoerung.nachKandidaten;
              stoerung.nachKandidaten = null;
              await eingriff();
            }
            if (stoerung.alles) throw new Error("Datenbank antwortet nicht");
            if (stoerung.nummernLesen && NUMMERN_LESEN.test(text)) throw new Error("Datenbank antwortet nicht");
            if (stoerung.kunde && werte?.includes(stoerung.kunde)) throw new Error("Daten dieses Kunden nicht lesbar");
            const antwort = await client.query(text, werte);
            await eingreifenNachGescheitertemErsatz(antwort);
            return antwort;
          },
        }),
        ),
      ),
  };
  return { laeufer, stoerung };
}

async function serverStarten(runner) {
  const { laeufer, stoerung } = gestoerterLaeufer(runner);
  const store = makePgStoreMitSperre(laeufer);
  await store.init();
  const zeilen = [];
  const logger = {
    log: (zeile) => {
      if (zeile.startsWith(KANDIDATEN_GEFUNDEN)) stoerung.kandidatenGefunden = true;
      zeilen.push(zeile);
    },
    warn: () => {},
    error: (zeile) => zeilen.push(zeile),
  };
  const optionen = (provisioner, maxNumbers) => ({
    store,
    config: konfiguration(maxNumbers),
    numberProvisioning: () => provisioner,
    sipRegistrar: registrierer,
    inboundTrunkSchreiber: null,
    logger,
  });
  return {
    stoerung,
    tausche: (provisioner, maxNumbers) => runNummerntausch(optionen(provisioner, maxNumbers)),
    speichern: () => store.nummernSichern(KUNDE),
    starte: (provisioner, maxNumbers) => starteNummerntausch(optionen(provisioner, maxNumbers)),
    ergebnisse: () => zeilen.filter((zeile) => zeile.startsWith("[nummerntausch] tenant=")).map((zeile) => zeile.split("ergebnis=")[1]),
  };
}

async function datenbankMitAlterNummer(t) {
  t.mock.method(console, "log", () => {});
  t.mock.method(console, "error", () => {});
  const { db, runner } = await makePgTestStore();
  for (const kunde of [KUNDE, ANDERER_KUNDE]) {
    await db.query(MANDANT_SETZEN, [kunde]);
    await db.query(KUNDE_ANLEGEN, [kunde]);
  }
  await nummerEinfuegen(db, { id: ALT_ID, tenantId: KUNDE, e164: ALT_E164, country: "DE", providerNumberId: "pn_alt" });
  const alsKunde = async (sql, werte, kunde = KUNDE) => {
    await db.query(MANDANT_SETZEN, [kunde]);
    return (await db.query(sql, werte)).rows.map((zeile) => ({ ...zeile }));
  };
  return {
    db,
    starten: () => serverStarten(runner),
    nummern: () => alsKunde(NUMMERN_DES_KUNDEN, [KUNDE]),
    spuren: () => alsKunde(SPUREN_DES_KUNDEN, [KUNDE]),
    alteNummer: async () => (await alsKunde(NUMMERN_DES_KUNDEN, [KUNDE])).find(({ id }) => id === ALT_ID),
    ersatzNummern: async () => (await alsKunde(NUMMERN_DES_KUNDEN, [KUNDE])).filter(({ id }) => id !== ALT_ID),
    altFreigeben: () => alsKunde(FREIGEBEN, [ALT_ID]),
    kundeAnlegen: (kunde) => alsKunde(KUNDE_ANLEGEN_FALLS_NEU, [kunde], kunde),
    kundeSperren: () => alsKunde(KUNDE_SPERREN, [KUNDE]),
    ersatzAktivierenWieServerA: () => alsKunde(ERSATZ_AKTIVIEREN, [ERSATZ_ID, ERSATZ_E164_VON_A]),
    ersatzFreigebenWieServerA: () => alsKunde(FREIGEBEN, [ERSATZ_ID]),
    ersatzVonServerA: async ({ status, e164 = null, anspruchSekunden = null }) => {
      await nummerEinfuegen(db, { id: ERSATZ_ID, tenantId: KUNDE, e164, status, country: "US", providerNumberId: e164 ? "pn_ersatz_a" : null, providerAgentPhoneNumberId: e164 ? "phnum_ersatz_a" : null });
      if (anspruchSekunden !== null) await alsKunde(ANSPRUCH_SETZEN, [ERSATZ_ID, anspruchSekunden]);
      await tauschspurEinfuegen(db, { tenantId: KUNDE, alt: ALT_ID, ersatz: ERSATZ_ID, createdAt: ANGELEGT_AM });
    },
  };
}

const ohneAnbieter = (spur) => assert.deepEqual(spur, { anfragen: 0, bestellungen: [] }, "der Anbieter wurde gefragt");

test("Kriterium 1: Server A hat Ersatznummer und Spur angelegt und ist abgebrochen; nach Ablauf seines Kaufanspruchs setzt B mit derselben Ersatznummer fort", GRENZE, async (t) => {
  const welt = await datenbankMitAlterNummer(t);
  const serverB = await welt.starten();
  await welt.ersatzVonServerA({ status: "provisioning", anspruchSekunden: -60 });
  const { spur, provisioner } = anbieter();

  await serverB.tausche(provisioner);

  assert.deepEqual(spur.bestellungen, [kundenreferenz(ERSATZ_ID)], "B bestellt genau einmal, und zwar für die Ersatznummer von A");
  assert.deepEqual(await welt.ersatzNummern(), [{ id: ERSATZ_ID, status: "active", e164: ERSATZ_E164 }], "es gibt genau eine Ersatzzeile");
  assert.deepEqual(await welt.spuren(), [{ number_id: ERSATZ_ID, attempts: 2 }], "die eine Spur zählt den zweiten Versuch");
});

test("Kriterium 1: Solange der Kaufanspruch von Server A gilt, bestellt B nichts und zählt keinen Versuch", GRENZE, async (t) => {
  const welt = await datenbankMitAlterNummer(t);
  const serverB = await welt.starten();
  await welt.ersatzVonServerA({ status: "provisioning", anspruchSekunden: 600 });
  const { spur, provisioner } = anbieter();

  await serverB.tausche(provisioner);

  assert.deepEqual(spur.bestellungen, [], "B bestellt nicht, solange A kauft");
  assert.deepEqual(await welt.ersatzNummern(), [{ id: ERSATZ_ID, status: "provisioning", e164: null }]);
  assert.deepEqual(await welt.spuren(), [{ number_id: ERSATZ_ID, attempts: 1 }]);
  assert.equal((await welt.alteNummer()).status, "active");
});

test("Kriterium 2: Hat Server A schon fertig getauscht, fragt B den Anbieter nichts", GRENZE, async (t) => {
  const welt = await datenbankMitAlterNummer(t);
  const serverB = await welt.starten();
  await welt.ersatzVonServerA({ status: "active", e164: ERSATZ_E164 });
  await welt.altFreigeben();
  const { spur, provisioner } = anbieter();

  await serverB.tausche(provisioner);

  ohneAnbieter(spur);
  assert.deepEqual(await welt.nummern(), [
    { id: ALT_ID, status: "released", e164: ALT_E164 },
    { id: ERSATZ_ID, status: "active", e164: ERSATZ_E164 },
  ]);
});

test("Kriterium 3: Tauschen zwei Server gleichzeitig, gibt es eine Ersatznummer, eine Spur mit einem Versuch und eine Bestellung", GRENZE, async (t) => {
  const welt = await datenbankMitAlterNummer(t);
  const serverA = await welt.starten();
  const serverB = await welt.starten();
  const { spur, provisioner } = anbieter();

  await Promise.all([serverA.tausche(provisioner), serverB.tausche(provisioner)]);

  const ersatz = await welt.ersatzNummern();
  assert.equal(ersatz.length, 1, `genau eine Ersatzzeile, bekommen: ${JSON.stringify(ersatz)}`);
  assert.deepEqual(spur.bestellungen, [kundenreferenz(ersatz[0].id)], "genau eine Bestellung beim Anbieter");
  assert.deepEqual(await welt.spuren(), [{ number_id: ersatz[0].id, attempts: 1 }]);
});

test("Kriterium 4: Ist die Plattformgrenze nur durch Nummern erreicht, die B nicht kennt, endet der Tausch mit plattformdecke ohne Ersatz und ohne Bestellung", GRENZE, async (t) => {
  const welt = await datenbankMitAlterNummer(t);
  const serverB = await welt.starten();
  for (const nr of [1, 2])
    await nummerEinfuegen(welt.db, { id: `num_fremd_${nr}`, tenantId: ANDERER_KUNDE, e164: `+1202555020${nr}`, country: "US", providerNumberId: `pn_fremd_${nr}` });
  const { spur, provisioner } = anbieter();

  await serverB.tausche(provisioner, DREI_PLAETZE);

  assert.deepEqual(serverB.ergebnisse(), ["plattformdecke"]);
  ohneAnbieter(spur);
  assert.deepEqual(await welt.ersatzNummern(), []);
  assert.deepEqual(await welt.spuren(), []);
});

test("Kriterium 5: Antwortet die Datenbank beim Suchen der Kandidaten nicht, fragt der Tausch den Anbieter nichts und die alte Nummer bleibt aktiv", GRENZE, async (t) => {
  const welt = await datenbankMitAlterNummer(t);
  const serverB = await welt.starten();
  const { spur, provisioner } = anbieter();
  serverB.stoerung.nummernLesen = true;

  await serverB.starte(provisioner);

  serverB.stoerung.nummernLesen = false;
  ohneAnbieter(spur);
  assert.equal((await welt.alteNummer()).status, "active");
  assert.deepEqual(await welt.ersatzNummern(), []);
});

test("Kriterium 5: Antwortet die Datenbank beim Anfordern des Ersatzes nicht, fragt der Tausch den Anbieter nichts und die alte Nummer bleibt aktiv", GRENZE, async (t) => {
  const welt = await datenbankMitAlterNummer(t);
  const serverB = await welt.starten();
  const { spur, provisioner } = anbieter();
  serverB.stoerung.nachKandidaten = async () => {
    serverB.stoerung.alles = true;
  };

  await serverB.starte(provisioner);

  serverB.stoerung.alles = false;
  ohneAnbieter(spur);
  assert.equal((await welt.alteNummer()).status, "active");
  assert.deepEqual(await welt.ersatzNummern(), []);
});

test("Kriterium 6: Ist die alte Nummer beim Anfordern nicht mehr aktiv und hat keine Spur, wird kein Ersatz angelegt und nichts bestellt", GRENZE, async (t) => {
  const welt = await datenbankMitAlterNummer(t);
  const serverB = await welt.starten();
  const { spur, provisioner } = anbieter();
  serverB.stoerung.nachKandidaten = async () => {
    await welt.altFreigeben();
  };

  await serverB.tausche(provisioner);

  assert.deepEqual(serverB.ergebnisse(), ["kauf_fehlgeschlagen"]);
  ohneAnbieter(spur);
  assert.deepEqual(await welt.ersatzNummern(), []);
  assert.deepEqual(await welt.spuren(), []);
});

test("Kriterium 7: Ist der Kunde in der Datenbank gesperrt, die Kopie von B führt ihn aber als aktiv, wird nicht getauscht", GRENZE, async (t) => {
  const welt = await datenbankMitAlterNummer(t);
  const serverB = await welt.starten();
  await welt.kundeSperren();
  const { spur, provisioner } = anbieter();

  await serverB.tausche(provisioner);

  ohneAnbieter(spur);
  assert.equal((await welt.alteNummer()).status, "active");
  assert.deepEqual(await welt.ersatzNummern(), []);
});

test("Aktiviert Server A die Ersatznummer, während B den Tausch fortsetzen will, fällt sie nicht auf provisioning zurück und B bestellt keine zweite", GRENZE, async (t) => {
  const welt = await datenbankMitAlterNummer(t);
  const serverB = await welt.starten();
  await welt.ersatzVonServerA({ status: "failed", anspruchSekunden: -60 });
  const { spur, provisioner } = anbieter();
  let aktiviert = false;
  serverB.stoerung.nachGescheitertemErsatzGelesen = async () => {
    await welt.ersatzAktivierenWieServerA();
    aktiviert = true;
  };

  await serverB.tausche(provisioner);

  assert.equal(aktiviert, true, "Aufbau: A hat aktiviert, nachdem B den Ersatz beim Anfordern als failed gelesen hat");
  assert.deepEqual(spur.bestellungen, [], "B bestellt keine zweite Nummer für einen Ersatz, den A schon aktiviert hat");
  assert.deepEqual(await welt.ersatzNummern(), [{ id: ERSATZ_ID, status: "active", e164: ERSATZ_E164_VON_A }], "die von A aktivierte Ersatznummer bleibt aktiv und behält ihre Rufnummer");
});

test("Gibt Server A die Ersatznummer frei, während B den Tausch fortsetzen will, bestellt B nichts, öffnet sie nicht wieder und meldet manuell", GRENZE, async (t) => {
  const welt = await datenbankMitAlterNummer(t);
  const serverB = await welt.starten();
  await welt.ersatzVonServerA({ status: "failed", anspruchSekunden: -60 });
  const { spur, provisioner } = anbieter();
  let freigegeben = false;
  serverB.stoerung.nachGescheitertemErsatzGelesen = async () => {
    await welt.ersatzFreigebenWieServerA();
    freigegeben = true;
  };

  await serverB.tausche(provisioner);

  assert.equal(freigegeben, true, "Aufbau: A hat freigegeben, nachdem B den Ersatz beim Anfordern als failed gelesen hat");
  assert.deepEqual(serverB.ergebnisse(), ["manuell"], "eine freigegebene Ersatznummer muss ein Mensch ansehen");
  ohneAnbieter(spur);
  assert.deepEqual(await welt.ersatzNummern(), [{ id: ERSATZ_ID, status: "released", e164: null }], "die freigegebene Ersatznummer wird nicht wieder geöffnet");
  assert.equal((await welt.alteNummer()).status, "active", "die alte Nummer bleibt aktiv");
});

test("Hat die Ersatznummer schon eine Rufnummer, ist aber noch nicht aktiv, kauft der Tausch keine zweite, sondern meldet manuell", GRENZE, async (t) => {
  const welt = await datenbankMitAlterNummer(t);
  const serverB = await welt.starten();
  await welt.ersatzVonServerA({ status: "provisioning", e164: ERSATZ_E164 });
  const { spur, provisioner } = anbieter();

  await serverB.tausche(provisioner);

  assert.deepEqual(serverB.ergebnisse(), ["manuell"]);
  ohneAnbieter(spur);
  assert.deepEqual(await welt.ersatzNummern(), [{ id: ERSATZ_ID, status: "provisioning", e164: ERSATZ_E164 }], "die Ersatznummer ist unverändert");
  assert.deepEqual(await welt.spuren(), [{ number_id: ERSATZ_ID, attempts: 1 }], "es zählt kein weiterer Versuch");
});

const NACHBARN_OHNE_TAUSCHBEDARF = [
  { wer: "ein Kunde mit aktiver +1-Nummer", kunde: ANDERER_KUNDE, e164: "+12025550201", status: "active" },
  { wer: "ein Kunde mit freigegebener +49-Nummer", kunde: ANDERER_KUNDE, e164: "+4915799990078", status: "released" },
  { wer: "der Betreiber mit aktiver +49-Nummer", kunde: BETREIBER, e164: "+4915799990079", status: "active" },
];

for (const { wer, kunde, e164, status } of NACHBARN_OHNE_TAUSCHBEDARF)
  test(`Nicht lesbare Daten eines Nachbarn ohne Tauschbedarf halten den Tausch der anderen nicht auf: ${wer}`, GRENZE, async (t) => {
    const welt = await datenbankMitAlterNummer(t);
    await welt.kundeAnlegen(kunde);
    await nummerEinfuegen(welt.db, { id: "num_nachbar", tenantId: kunde, e164, status, providerNumberId: "pn_nachbar" });
    const serverB = await welt.starten();
    const { provisioner } = anbieter();
    serverB.stoerung.kunde = kunde;

    await serverB.starte(provisioner);

    assert.deepEqual(serverB.ergebnisse(), ["ersatz_aktiv"], "genau der Kunde mit Tauschbedarf wird getauscht");
  });

test("Lehnt der Anbieter jede Bestellung ab, bleibt es über zwei Server bei drei Kaufversuchen, auch wenn der erste Server seinen älteren Stand speichert", GRENZE, async (t) => {
  const welt = await datenbankMitAlterNummer(t);
  const serverA = await welt.starten();
  const serverB = await welt.starten();
  let bestellungen = 0;
  const provisioner = {
    ...anbieter().provisioner,
    async orderNumber() {
      bestellungen += 1;
      throw new Error("Bestellung abgelehnt");
    },
  };

  await serverA.tausche(provisioner);
  await serverB.tausche(provisioner);
  await serverB.tausche(provisioner);
  await serverA.speichern();
  await serverA.tausche(provisioner);

  assert.equal(bestellungen, 3, "nach drei abgelehnten Bestellungen wird nicht weiter bestellt");
  assert.deepEqual((await welt.spuren()).map(({ attempts }) => attempts), [3]);
  assert.deepEqual(serverA.ergebnisse(), ["kauf_fehlgeschlagen", "manuell"]);
});

test("Ein Kunde, der erst nach dem Start des Servers in die Datenbank kam, wird getauscht", GRENZE, async (t) => {
  const welt = await datenbankMitAlterNummer(t);
  await welt.altFreigeben();
  const serverB = await welt.starten();
  await welt.kundeAnlegen(NEUER_KUNDE);
  await nummerEinfuegen(welt.db, { id: "num_neuer_kunde", tenantId: NEUER_KUNDE, e164: "+4915799990080", country: "DE", providerNumberId: "pn_neuer_kunde" });
  const { spur, provisioner } = anbieter();

  await serverB.starte(provisioner);

  assert.deepEqual(serverB.ergebnisse(), ["ersatz_aktiv"]);
  assert.equal(spur.bestellungen.length, 1, "genau eine Bestellung beim Anbieter");
});
