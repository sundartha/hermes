import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { maskNumber } from "../../src/utils/eingang.ts";
import { schalteNebenkanaeleAb, EL_OUTBOUND_CONFIG, seedState } from "../helpers.js";
import { oeffneFassadeAufTestdatenbank } from "../pg-helpers.js";
import { saeeBestand } from "../gemeinsam/testdatenbank-bestand.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { fehlerausgabeVonAsync } from "../gemeinsam/fehlerausgabe.js";
import { mitSperreGelesen } from "../gemeinsam/sperre-gelesen-attrappe.js";
import { KONTINGENT_JE_TARIF, aboMitFreienMinuten, keineGebuchtenMinuten } from "../helpers/freie-minuten.js";
import { vorspannDiAttrappe, vorspannKonfig, vorspannSeedNummer } from "../gemeinsam/vorspann-fahrzeug.js";
import { auflegenUeber } from "./auflegen-ueber-attrappe.js";

const TENANT = "T";
const OBJECTIVE = "Termin vereinbaren";
const OPENING_SENTENCE = "Es geht um Folgendes: Termin vereinbaren.";
const HTTP_OK = 200;
const HTTP_CLIENT_ERROR = 400;
const HTTP_SERVICE_UNAVAILABLE = 503;
const HTTP_FORBIDDEN = 403;
const HTTP_BAD_GATEWAY = 502;
const ANBIETERSTATUS = 500;
const WURF_MARKER = "interner-datenquellen-defekt";

const NUMMERN_BEREICH = 10_000_000;

schalteNebenkanaeleAb();
const { speicher, db } = await oeffneFassadeAufTestdatenbank();
await saeeBestand(db, seedState({ tenants: [{ id: TENANT, status: "active" }] }));
const { makeCallRoutes } = await import("../../src/anrufe/routen/api-calls.ts");
const { erzeugeAbrechnungsverfolgung, hangUpAction: echtesAuflegen, makeOutboundGates, GATE_ERROR_GRUND } = await import("../../src/anrufe/eingang.ts");

let nummernZaehler = 0;
const naechstesZiel = () => `+49171${String((nummernZaehler += 1) % NUMMERN_BEREICH).padStart(7, "0")}`;

const OFFENES_PROFIL = Object.freeze({
  unrestricted: true,
  allowedCountryCodes: null,
  maxCallsPerHour: null,
  allowedNumbers: [],
  allowConsult: false,
});

const PREISLISTE = Object.freeze({ preisJeMinute: async () => 40_100, stand: async () => ({ zeilen: 1 }) });

function kettenStore(overrides = {}) {
  return {
    kunde: async () => ({
      ownerName: "Alice",
      firstName: "Alice",
      country: "DE",
      privateNumber: null,
      profile: OFFENES_PROFIL,
      settings: { allowResearch: false },
    }),
    anrufpauseGelesen: async () => false,
    countOutboundCallsSince: () => 0,
    tenantPrivateNumber: () => null,
    tenantGeo: () => ({ country: "DE" }),
    aktiveNummerVon: async (tenantId) =>
      vorspannSeedNummer({ tenantId, nummer: "+491700000000", registrierung: "phnum_secp6" }),
    numberRecordByE164: async (e164) => ({ e164, tenantId: TENANT, providerAgentPhoneNumberId: "phnum_secp6" }),
    kycReached: () => true,
    tenantContext: () => ({ ownerName: "Alice", settings: { allowResearch: false } }),
    resolveProfile: () => ({
      unrestricted: true,
      allowedCountryCodes: null,
      maxCallsPerHour: null,
      allowedNumbers: [],
      allowConsult: false,
    }),
    tenantInactive: () => false,
    billingHoldActive: () => null,
    tenantActiveSubscriber: () => true,
    tenantSubscription: () => aboMitFreienMinuten(),
    gebuchteSprachminuten: keineGebuchtenMinuten,
    zusatzminuten: async () => 0,
    activeCallsForSql: async () => [],
    preisliste: PREISLISTE,
    beanspruecheAnruf: (...argumente) => speicher.beanspruecheAnruf(...argumente),
    recordCostProfile: () => {},
    recordCallControlId: async () => {},
    ...overrides,
  };
}

function zaehlenderStore(basis, werfendeQuelle = null) {
  const aufrufe = new Map();
  const gezaehlt = (methoden) =>
    Object.fromEntries(
      Object.entries(methoden).map(([name, fn]) => [
        name,
        (...args) => {
          aufrufe.set(name, (aufrufe.get(name) || 0) + 1);
          if (name === werfendeQuelle) throw new Error(`${WURF_MARKER} quelle=${name}`);
          return fn(...args);
        },
      ]),
    );
  const { preisliste, ...methoden } = basis;
  return { store: mitSperreGelesen({ ...gezaehlt(methoden), preisliste: gezaehlt(preisliste) }), aufrufe };
}

function testConfig(overrides = {}) {
  return withConfigNamespaces({
    outboundFrozen: false,
    assistantContextEnabled: false,
    paymentEnabled: false,
    platformSpendCapCents: 800,
    allowedCountryCodes: ["+49"],
    maxCallsPerHour: 100,
    perTargetWindowMs: 3600000,
    perTargetCallCap: 100,
    multiTenant: false,
    ...vorspannKonfig([TENANT], EL_OUTBOUND_CONFIG),
    telnyxAssistant: { enabled: false },
    telnyxElevenLabs: {},
    voiceEngine: "budget",
    publicUrl: "http://127.0.0.1:1",
    minutenJeTarif: KONTINGENT_JE_TARIF,
    ...overrides,
  });
}

async function anrufeAn(to) {
  const { rows } = await db.query("SELECT count(*)::int AS anzahl FROM call WHERE to_e164 = $1", [to]);
  return rows[0].anzahl;
}

async function postCall({
  store,
  aufrufe,
  config,
  audit = () => {},
  voiceControl = () => ({}),
  attrappe = vorspannDiAttrappe(),
  terminateAndBillCall = async () => {},
  hangUpAction = () => null,
}) {
  await db.query("DELETE FROM leitungsplatz");
  const to = naechstesZiel();
  const { gates: outboundGates, callQuotaDenial } = makeOutboundGates({
    store,
    config,
    requestTenant: () => TENANT,
    internalIdentity: () => null,
    OWNER_ID: "owner",
    TENANT_REJECT: "reject",
    meldePreislisteAusfall: () => {},
    audit,
  });
  const app = express();
  app.use(express.json());
  app.use(
    makeCallRoutes({
      ...attrappe,
      store,
      leitungsplaetze: speicher.leitungsplaetze,
      config,
      audit,
      outboundGates,
      callQuotaDenial,
      voiceControl,
      auflegen: auflegenUeber(voiceControl),
      terminateAndBillCall,
      hangUpAction,
      billThunk: () => () => {},
      finishCall: () => {},
      arm: { armMaxDurationTimer: () => {}, armReserveReleaseTimer: () => {} },
      tenant: {
        requestTenant: () => TENANT,
        requireTenant: () => TENANT,
        tenantOwnsCall: () => true,
      },
      consultDelivery: { waitForEvent: async () => ({}) },
      internalIdentity: () => null,
      OWNER_ID: "owner",
    }),
  );
  const server = await new Promise((resolve) => {
    const srv = app.listen(0, "127.0.0.1", () => resolve(srv));
  });
  try {
    const res = await abrufMitFrist(`http://127.0.0.1:${server.address().port}/api/calls`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ to, objective: OBJECTIVE, opening_sentence: OPENING_SENTENCE }),
    });
    return { status: res.status, body: await res.json(), wahlversuche: attrappe.gewaehlt.length, aufrufe, to };
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

const VARIANTE = Object.freeze({
  STANDARD: "standard",
  EINGESCHRAENKT: "eingeschraenkt",
  BEZAHLPFLICHTIG: "bezahlpflichtig",
  ZIEL_OHNE_PREIS: "ziel ohne preis",
});

const VARIANTEN = Object.freeze({
  [VARIANTE.STANDARD]: { store: {}, config: {} },
  [VARIANTE.EINGESCHRAENKT]: {
    store: {
      kunde: async () => ({ ownerName: "Alice", country: "DE", privateNumber: null, profile: { ...OFFENES_PROFIL, unrestricted: false } }),
    },
    config: {},
  },
  [VARIANTE.BEZAHLPFLICHTIG]: { store: {}, config: { paymentEnabled: true } },
  [VARIANTE.ZIEL_OHNE_PREIS]: { store: { preisliste: { ...PREISLISTE, preisJeMinute: async () => null } }, config: {} },
});

const KETTEN_QUELLEN = Object.freeze({
  anrufpauseGelesen: VARIANTE.STANDARD,
  kunde: VARIANTE.STANDARD,
  aktiveNummerVon: VARIANTE.STANDARD,
  kycReached: VARIANTE.STANDARD,
  countOutboundCallsSince: VARIANTE.STANDARD,
  tenantInactive: VARIANTE.STANDARD,
  tenantSubscription: VARIANTE.BEZAHLPFLICHTIG,
  gebuchteSprachminuten: VARIANTE.STANDARD,
  zusatzminuten: VARIANTE.STANDARD,
  tenantActiveSubscriber: VARIANTE.EINGESCHRAENKT,
  activeCallsForSql: VARIANTE.STANDARD,
  preisJeMinute: VARIANTE.STANDARD,
  stand: VARIANTE.ZIEL_OHNE_PREIS,
  beanspruecheAnruf: VARIANTE.STANDARD,
});

const KOPIE_LESER = Object.freeze(["tenantPrivateNumber", "tenantGeo", "tenantContext", "resolveProfile"]);

const NICHT_KETTEN_QUELLEN = Object.freeze([
  ...KOPIE_LESER,
  "billingHoldActive",
  "numberRecordByE164",
  "recordCostProfile",
  "recordCallControlId",
]);

async function postMitWerfenderQuelle(quelle, variante) {
  const { store: storeOverrides, config: configOverrides } = VARIANTEN[variante];
  const { store, aufrufe } = zaehlenderStore(kettenStore(storeOverrides), quelle);
  return postCall({ store, aufrufe, config: testConfig(configOverrides) });
}

test("SEC-P6-1: Kontrolle - saubere Kette waehlt GENAU EINMAL und antwortet 200", async () => {
  const { store, aufrufe } = zaehlenderStore(kettenStore());
  const ergebnis = await postCall({ store, aufrufe, config: testConfig() });
  assert.equal(ergebnis.status, HTTP_OK);
  assert.equal(ergebnis.body.ok, true);
  assert.equal(
    ergebnis.wahlversuche,
    1,
    "ohne diese Kontrolle waere 'Spion bleibt bei 0' unten wertlos",
  );
});

test("SEC-P6-2: JEDE werfende Datenquelle der Kette -> Status >= 400 UND null Wahlversuche", async () => {
  for (const [quelle, variante] of Object.entries(KETTEN_QUELLEN)) {
    const { status, body, wahlversuche, aufrufe, to } = await postMitWerfenderQuelle(
      quelle,
      variante,
    );
    assert.ok(
      (aufrufe.get(quelle) || 0) > 0,
      `${quelle} wurde in Variante ${variante} nie gefragt - dieser Fall misst nichts`,
    );
    assert.ok(status >= HTTP_CLIENT_ERROR, `${quelle}: geantwortet wurde mit ${status}`);
    assert.equal(wahlversuche, 0, `${quelle}: es wurde gewaehlt`);
    assert.equal(await anrufeAn(to), 0, `${quelle}: ein Anruf-Datensatz entstand`);
    assert.ok(body.error, `${quelle}: die Antwort nennt keinen Grund`);
  }
});

test("SEC-P6-2b: die Erwartungstabelle deckt den Store vollstaendig ab", () => {
  const bekannt = [...Object.keys(KETTEN_QUELLEN), ...NICHT_KETTEN_QUELLEN].sort();
  const { preisliste, ...methoden } = kettenStore();
  assert.deepEqual(
    [...Object.keys(methoden), ...Object.keys(preisliste)].sort(),
    bekannt,
    "eine neue Store-Methode MUSS als Gate-Datenquelle eingeordnet oder ausdruecklich " +
      "ausgenommen werden - sonst waechst der Store still an diesem Waechter vorbei",
  );
});

test("SEC-P6-3: ein geworfenes Gate BRICHT AB - spaetere Gates laufen nicht", async () => {
  const { aufrufe, wahlversuche, status } = await postMitWerfenderQuelle(
    "kycReached",
    VARIANTE.STANDARD,
  );
  assert.equal(status, HTTP_SERVICE_UNAVAILABLE);
  assert.equal(aufrufe.get("gebuchteSprachminuten") || 0, 0, "ein spaeteres Gate lief");
  assert.equal(wahlversuche, 0);
});

test("SEC-P6-4: ist der Kunde nicht lesbar, stirbt auch die Metrik-Dimension (Land) mit, und es wird trotzdem geantwortet", async () => {
  const { status, body, wahlversuche } = await postMitWerfenderQuelle(
    "kunde",
    VARIANTE.STANDARD,
  );
  assert.equal(status, HTTP_SERVICE_UNAVAILABLE);
  assert.equal(body.error, GATE_ERROR_GRUND, "error traegt den Sperrgrund gate_error als Kennung");
  assert.equal(wahlversuche, 0);
});

test("SEC-P6-5: wirft audit() selbst, wird die Ablehnung trotzdem zugestellt", async () => {
  const { store, aufrufe } = zaehlenderStore(kettenStore({ kycReached: () => false }));
  const { status, body, wahlversuche } = await postCall({
    store,
    aufrufe,
    config: testConfig(),
    audit: () => {
      throw new Error(WURF_MARKER);
    },
  });
  assert.equal(status, HTTP_FORBIDDEN, "die Ablehnung des kyc-Gates bleibt eine 403");
  assert.ok(body.error);
  assert.equal(wahlversuche, 0);
});

test("SEC-P6-6: der Fehlerpfad ist als gate_error auditiert und nennt kein Innenleben", async () => {
  const zeilen = [];
  const { store, aufrufe } = zaehlenderStore(kettenStore(), "kunde");
  const { status, body } = await postCall({
    store,
    aufrufe,
    config: testConfig(),
    audit: (event, _req, detail) => zeilen.push(`${event} ${detail}`),
  });
  assert.equal(status, HTTP_SERVICE_UNAVAILABLE);
  const zeile = zeilen.find((kandidat) => kandidat.includes(`grund=${GATE_ERROR_GRUND}`));
  assert.ok(zeile, `keine Audit-Zeile mit grund=${GATE_ERROR_GRUND}: ${zeilen.join(" | ")}`);
  assert.ok(zeile.includes("gate=kunde_lesen"), `die Zeile nennt das gescheiterte Gate nicht: ${zeile}`);
  const antwort = JSON.stringify(body);
  assert.ok(!antwort.includes(WURF_MARKER), "die Antwort traegt die Meldung des Wurfs");
  assert.ok(!antwort.includes("kunde"), "die Antwort traegt einen internen Namen");
});

test("SEC-P6-7: ein nicht lesbarer Auftraggeber-Name wird nicht als Klammer im Sprechtext abgelehnt, die Kette lehnt mit gate_error ab", async () => {
  const { status, body, wahlversuche } = await postMitWerfenderQuelle(
    "kunde",
    VARIANTE.STANDARD,
  );
  assert.equal(status, HTTP_SERVICE_UNAVAILABLE);
  assert.equal(body.error, GATE_ERROR_GRUND, "error traegt den Sperrgrund gate_error als Kennung");
  assert.equal(body.reason, GATE_ERROR_GRUND);
  assert.equal(wahlversuche, 0);
});

test("die Kopie im Speicher entscheidet nichts: werfen ihre Leser, laeuft der Anruf mit dem frisch gelesenen Kunden", async () => {
  for (const quelle of KOPIE_LESER) {
    const { status, body, wahlversuche } = await postMitWerfenderQuelle(quelle, VARIANTE.STANDARD);
    assert.equal(status, HTTP_OK, `${quelle}: ${status} ${JSON.stringify(body)}`);
    assert.equal(wahlversuche, 1, `${quelle}: es wurde nicht gewaehlt`);
  }
});

test("6759: lehnt der Speicher die Call-Control-ID des gewaehlten Beins ab, antwortet der Anruf nicht mit 200", async (t) => {
  t.mock.method(console, "error", () => {});
  const abgelehnt = kettenStore({
    recordCallControlId: async () => {
      throw new Error("Kennung abgelehnt");
    },
  });
  const { store, aufrufe } = zaehlenderStore(abgelehnt);
  const ergebnis = await postCall({ store, aufrufe, config: testConfig() });
  assert.equal(ergebnis.wahlversuche, 1);
  assert.equal(aufrufe.get("recordCallControlId"), 1);
  assert.ok(ergebnis.status >= HTTP_CLIENT_ERROR, String(ergebnis.status));
});

async function postMitAbgelehnterKennung({ auflegenGelingt }) {
  let aufgelegt = 0;
  let callId = null;
  const abgelehnt = kettenStore({
    recordCallControlId: async (id) => {
      callId = id;
      throw new Error("Kennung abgelehnt");
    },
  });
  const { store, aufrufe } = zaehlenderStore(abgelehnt);
  const zeilen = await fehlerausgabeVonAsync(async () => {
    const ergebnis = await postCall({
      store,
      aufrufe,
      config: testConfig(),
      voiceControl: () => ({
        endCallViaCallControl: async () => {
          aufgelegt += 1;
          if (!auflegenGelingt) throw new Error("Auflegen abgelehnt");
        },
      }),
    });
    assert.ok(ergebnis.status >= HTTP_CLIENT_ERROR, String(ergebnis.status));
  });
  return { zeilen, aufgelegt, callId };
}

test("6759: scheitert nach abgelehnter Kennung auch das Auflegen, wird es genau einmal mit Call-Id gemeldet", async () => {
  const { zeilen, aufgelegt, callId } = await postMitAbgelehnterKennung({ auflegenGelingt: false });
  assert.equal(aufgelegt, 1);
  const meldungen = zeilen.filter((zeile) => zeile.includes("Auflegen nach abgelehnter Kennung fehlgeschlagen"));
  assert.equal(meldungen.length, 1, zeilen.join(" | "));
  assert.ok(meldungen[0].includes(`call=${callId}:`), meldungen[0]);
  assert.ok(meldungen[0].includes("Auflegen abgelehnt"), meldungen[0]);
});

test("6759: gelingt nach abgelehnter Kennung das Auflegen, wird nichts gemeldet", async () => {
  const { zeilen, aufgelegt } = await postMitAbgelehnterKennung({ auflegenGelingt: true });
  assert.equal(aufgelegt, 1);
  assert.equal(zeilen.filter((zeile) => zeile.includes("Auflegen nach abgelehnter Kennung")).length, 0);
});

const ohneLeseweg = (zusatz) => ({
  ...Object.fromEntries(Object.entries(kettenStore()).filter(([name]) => name !== "anrufpauseGelesen")),
  ...zusatz,
});

const SPEICHER_OHNE_PAUSEN_LESEWEG = [
  ["ohne jeden Leseweg", {}],
  ["nur mit dem alten Kopie-Leser", { anrufpauseAktiv: () => false }],
];

for (const [fall, zusatz] of SPEICHER_OHNE_PAUSEN_LESEWEG) {
  test(`Anrufpause: ein Speicher ${fall} sperrt POST /api/calls mit quelle=anrufpause, es wird nicht gewaehlt`, async (t) => {
    t.mock.method(console, "error", () => {});
    const zeilen = [];
    const { store, aufrufe } = zaehlenderStore(ohneLeseweg(zusatz));
    const ergebnis = await postCall({
      store,
      aufrufe,
      config: testConfig(),
      audit: (event, _req, detail) => zeilen.push(`${event} ${detail}`),
    });
    assert.equal(ergebnis.status, HTTP_FORBIDDEN);
    assert.equal(ergebnis.body.error, "frozen");
    assert.deepEqual(zeilen, [`place_call_denied to=${maskNumber(ergebnis.to)} grund=frozen quelle=anrufpause`]);
    assert.equal(ergebnis.wahlversuche, 0, "trotz nicht lesbarer Anrufpause wurde gewaehlt");
    assert.equal(await anrufeAn(ergebnis.to), 0, "ein Anruf-Datensatz entstand");
  });
}

const leitungAngerufener = (callId) => `cc_callee_${callId}`;
const leitungElevenLabs = (callId) => `cc_el_${callId}`;

const datenbankFaelltAus = async () => {
  throw new Error("Datenbank nicht erreichbar");
};

function wahlScheitertNachdemLeitungenOffenSind({ mitElevenLabs }) {
  const anruf = { id: null };
  const attrappe = vorspannDiAttrappe();
  attrappe.vorspannAblauf.waehle = async ({ call }) => {
    anruf.id = call.id;
    await speicher.recordCallControlId(call.id, leitungAngerufener(call.id));
    if (mitElevenLabs) await speicher.recordElCallControlId(call.id, leitungElevenLabs(call.id));
    throw Object.assign(new Error("Wahl abgelehnt"), { providerStatus: ANBIETERSTATUS });
  };
  return { attrappe, anruf };
}

async function postMitGescheiterterWahl({ mitElevenLabs = false, speicherausfall = {}, auflegen = async () => {} }) {
  const { attrappe, anruf } = wahlScheitertNachdemLeitungenOffenSind({ mitElevenLabs });
  const aufgelegt = [];
  const { store, aufrufe } = zaehlenderStore(
    kettenStore({
      leseCall: (...argumente) => speicher.leseCall(...argumente),
      recordFailureReason: (...argumente) => speicher.recordFailureReason(...argumente),
      beendeAnrufEinmal: (...argumente) => speicher.beendeAnrufEinmal(...argumente),
      ...speicherausfall,
    }),
  );
  const antwort = postCall({
    store,
    aufrufe,
    config: testConfig(),
    attrappe,
    terminateAndBillCall: erzeugeAbrechnungsverfolgung().terminateAndBillCall,
    hangUpAction: echtesAuflegen,
    voiceControl: () => ({
      endCallViaCallControl: async (leitung) => {
        aufgelegt.push(leitung);
        await auflegen();
      },
    }),
  });
  const ergebnis = await antwort.catch((fehler) => {
    if (!(fehler instanceof SyntaxError)) throw fehler;
    return { antwortOhneJson: true };
  });
  for (const ausgefallen of Object.keys(speicherausfall))
    assert.ok(aufrufe.get(ausgefallen) > 0, `Testaufbau: ${ausgefallen} wurde nie gefragt, dieser Fall misst nichts`);
  return { ...ergebnis, aufgelegt, callId: anruf.id };
}

test("8909: scheitert die Wahl und laesst sich das Ende des Anrufs nicht speichern, werden trotzdem beide offenen Leitungen genau einmal aufgelegt", async (t) => {
  t.mock.method(console, "error", () => {});
  const { aufgelegt, callId } = await postMitGescheiterterWahl({
    mitElevenLabs: true,
    speicherausfall: { beendeAnrufEinmal: datenbankFaelltAus },
  });
  assert.deepEqual(aufgelegt.sort(), [leitungAngerufener(callId), leitungElevenLabs(callId)], "Auflegebefehle an den Anbieter");
});

test("8909: scheitert die Wahl und laesst sich der Anruf danach nicht lesen, wird die Leitung des Angerufenen trotzdem genau einmal aufgelegt und der Kunde erfaehrt den Anbieterfehler", async (t) => {
  t.mock.method(console, "error", () => {});
  const { status, aufgelegt, callId } = await postMitGescheiterterWahl({ speicherausfall: { leseCall: datenbankFaelltAus } });
  assert.deepEqual(aufgelegt, [leitungAngerufener(callId)], "Auflegebefehle an den Anbieter");
  assert.equal(status, HTTP_BAD_GATEWAY);
});

test("8909: scheitert nach der Wahl auch das Auflegen, erfaehrt der Kunde den Anbieterfehler und das Protokoll nennt die womoeglich offene Leitung genau einmal mit Call-Id", async () => {
  const auflegefehler = "Auflegen abgelehnt";
  let ergebnis;
  const zeilen = await fehlerausgabeVonAsync(async () => {
    ergebnis = await postMitGescheiterterWahl({
      auflegen: async () => {
        throw new Error(auflegefehler);
      },
    });
  });
  assert.equal(ergebnis.status, HTTP_BAD_GATEWAY);
  const meldungen = zeilen.filter((zeile) => zeile.includes(auflegefehler));
  assert.equal(meldungen.length, 1, `Meldungen ueber das gescheiterte Auflegen, Protokoll: ${zeilen.join(" | ")}`);
  assert.ok(meldungen[0].includes(ergebnis.callId), meldungen[0]);
});
