import assert from "node:assert/strict";
import test from "node:test";
import { satzAusAuftrag } from "../helpers/begruessungssatz.js";

import { timezoneForCountry } from "../../src/kundenkonto/geo/resolve.ts";
import { LOCALES } from "../../src/i18n/locales.ts";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { DEFAULT_TIMEZONE } from "../../src/begriffe/sprache-zeit.ts";
import { countryForE164 } from "../../src/begriffe/rufnummern.ts";
import { TELNYX_TEST_OWNER_NUMBER, TELNYX_TEST_PEER_NUMBER, seedState } from "../helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { initInhaltAufTestdatenbank } from "./init-inhalt-testdatenbank.js";
import { AGENT_DATEIEN, agentKonfig, ladeAgentDatei } from "../helpers/el-vorlage-variablen.mjs";

const HTTP_OK = 200;

const OBJECTIVE = "Termin am Donnerstag vereinbaren (EL-START)";

const TENANT_A = "tenant-a";

const RESULT_POLL_MS = "150";

function seedOwner(tenantOverrides = {}) {
  return seedState({
    tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active", ...tenantOverrides }],
  });
}

function placeCall(srv, identity, auftrag = {}) {
  return abrufMitFrist(`${srv.localUrl}/api/calls`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(identity ? { "X-Internal-Identity": identity } : {}),
    },
    body: JSON.stringify({ to: TELNYX_TEST_PEER_NUMBER, objective: OBJECTIVE, opening_sentence: satzAusAuftrag(OBJECTIVE, auftrag.language), ...auftrag }),
  });
}

const VORSPANN_ENV = Object.freeze({
  ELEVENLABS_OUTBOUND_ENABLED: "true",
  ELEVENLABS_OUTBOUND_UEBER_TELNYX: "true",
  ELEVENLABS_OUTBOUND_VORSPANN: "true",
  ELEVENLABS_INBOUND_TENANT_IDS: `${BOOTSTRAP_TENANT_ID},${TENANT_A}`,
  ELEVENLABS_RESULT_POLL_MS: RESULT_POLL_MS,
});

async function withVorspann(options, run) {
  const srv = await starteHermesAufTestdatenbank({
    env: { ...VORSPANN_ENV, ...options.env },
    seed: options.seed,
    ownerNumber: options.ownerNumber,
  });
  try {
    return await run({ srv });
  } finally {
    await srv.stop();
  }
}

async function vorspannInit(srv, identity, auftrag = {}) {
  const res = await placeCall(srv, identity, auftrag);
  const antwort = await res.text();
  assert.equal(res.status, HTTP_OK, `Vorbedingung: der Anruf muss ueberhaupt starten: ${antwort}`);
  assert.ok(srv.vorspannAttrappe.pfade.includes("/v2/calls"), "Vorbedingung: der Vorspann-Anruf wurde gewaehlt");
  return initInhaltAufTestdatenbank(srv, { callId: JSON.parse(antwort).callId });
}

const ownCalls = async (srv) => (await srv.leseSpeicher()).calls.filter((call) => call.goal === OBJECTIVE);

const EROEFFNUNG_VARIABLE = "{{eroeffnung}}";

for (const datei of AGENT_DATEIEN) {
  test(`EL-START T5 (c, Mechanismus, gruen) ${datei}: first_message des Agenten ist nur die Variable eroeffnung`, () => {
    const { agent } = agentKonfig(datei);
    assert.equal(
      agent.first_message,
      EROEFFNUNG_VARIABLE,
      "first_message traegt nur die Variable eroeffnung; den Satz mit dem KI-Hinweis bildet der Code je Anruf (Issue 3735)",
    );
    assert.equal(agent.language, "en", "Sprache des Agenten und Sprache des Satzes gehoeren zusammen");
  });

  test(`EL-START T5 (e, Mechanismus, gruen) ${datei}: jede Sprache mit kuratiertem Offenlegungssatz hat ein Preset mit GENAU diesem Satz - und keine andere hat einen`, () => {
    const conversationConfig = agentKonfig(datei);
    const presets = conversationConfig.language_presets;
    const basisSprache = conversationConfig.agent.language;

    const ersterSatzVon = (preset) => preset?.overrides?.agent?.first_message ?? null;

    for (const sprache of Object.keys(LOCALES)) {
      if (sprache === basisSprache) continue;
      assert.ok(
        presets[sprache],
        `LOCALES fuehrt einen Offenlegungssatz fuer "${sprache}", ${datei} aber kein language_preset - ein Angerufener dieser Sprache hoert dann den ${basisSprache}-Satz`,
      );
      assert.equal(
        ersterSatzVon(presets[sprache]),
        EROEFFNUNG_VARIABLE,
        `das Preset "${sprache}" traegt nur die Variable eroeffnung - kein hier entstandener Wortlaut`,
      );
    }

    for (const [sprache, preset] of Object.entries(presets)) {
      if (LOCALES[sprache]) continue;
      assert.equal(
        ersterSatzVon(preset),
        null,
        `das Preset "${sprache}" traegt einen ersten Satz, den der Code nicht kennt - eine hier uebersetzte Offenlegung ist eine erfundene Rechtsaussage`,
      );
    }
  });

  test(`GQ-E1-05 ${datei}: der statische Rahmen ist allein die Variable eroeffnung`, () => {
    const conversationConfig = agentKonfig(datei);

    assert.equal(conversationConfig.agent.first_message, EROEFFNUNG_VARIABLE);
    for (const preset of Object.values(conversationConfig.language_presets)) {
      const satz = preset?.overrides?.agent?.first_message ?? null;
      if (satz !== null) assert.equal(satz, EROEFFNUNG_VARIABLE);
    }
  });
}

const OFFENLEGUNG_UNTERBRECHUNG = Object.freeze([
  Object.freeze({
    pfad: "conversation_config.agent.disable_first_message_interruptions",
    soll: true,
    zweck:
      "sperrt die Unterbrechung fuer den ERSTEN Satz und nur fuer ihn - ohne ihn bricht ein Huster auf der Leitung die Offenlegung ab, und Artikel 50 EU AI Act haengt an ihr",
  }),
  Object.freeze({
    pfad: "conversation_config.turn.transcribe_on_disabled_interruptions",
    soll: false,
    zweck:
      "verwirft, was waehrend des gesperrten Zuges erkannt wird - mit true kam ein Phantom-Zug der Anbieter-Erkennung als echter User-Zug beim Modell an und kippte den Anruf in eine fremde Sprache (2026-09-04, s. tasks/UEBERGABE-SPRACHDEFEKT.md)",
  }),
]);

const blattAnPfad = (wurzel, pfad) =>
  pfad.split(".").reduce((knoten, teil) => (knoten == null ? undefined : knoten[teil]), wurzel);

for (const datei of AGENT_DATEIEN) {
  test(`EL-START T5 (f, Mechanismus) ${datei}: die Offenlegung ist gegen Unterbrechung gesichert`, () => {
    const inhalt = ladeAgentDatei(datei);
    for (const { pfad, soll, zweck } of OFFENLEGUNG_UNTERBRECHUNG) {
      assert.equal(blattAnPfad(inhalt, pfad), soll, `${datei}: ${pfad} steht nicht auf ${soll}. Das Feld ${zweck}.`);
    }
  });
}

function stringBlaetter(wert) {
  if (typeof wert === "string") return [wert];
  if (!wert || typeof wert !== "object") return [];
  return Object.values(wert).flatMap(stringBlaetter);
}

function agentMaterial(inhalt) {
  return stringBlaetter([inhalt.dynamic_variables, inhalt.conversation_config_override]).join("\n");
}

const enthaelt = (material, wortlaut) => material.toLowerCase().includes(wortlaut.toLowerCase());

const OWNER_TZ = "Asia/Tokyo";
const CALLEE_NUMBER = "+33612345678";
const CALLEE_TZ = timezoneForCountry(countryForE164(CALLEE_NUMBER));

const DATUMS_SCHREIBWEISEN = Object.freeze([
  ["en-CA", { year: "numeric", month: "2-digit", day: "2-digit" }],
  ["en-US", { year: "numeric", month: "numeric", day: "numeric" }],
  ["en-US", { year: "numeric", month: "long", day: "numeric" }],
  ["en-GB", { year: "numeric", month: "long", day: "numeric" }],
  ["de-DE", { year: "numeric", month: "2-digit", day: "2-digit" }],
]);

const heuteIn = (zone) =>
  DATUMS_SCHREIBWEISEN.map(([locale, form]) =>
    new Intl.DateTimeFormat(locale, { ...form, timeZone: zone }).format(new Date()),
  );

const tenantAusStore = async (srv, tenantId) =>
  ((await srv.leseSpeicher()).tenants || []).find((tenant) => tenant.id === tenantId);

test("EL-START T7: die Zeitzone des Auftraggebers, die des Angerufenen und das heutige Datum reisen pro Anruf mit", async (ctx) => {
  await withVorspann(
    { seed: seedOwner({ timezone: OWNER_TZ }), ownerNumber: TELNYX_TEST_OWNER_NUMBER },
    async ({ srv }) => {
      const material = agentMaterial(await vorspannInit(srv, null, { to: CALLEE_NUMBER }));

      await ctx.test(
        "Vorbedingung: die Zeitzone des Auftraggebers steht am Tenant, gewaehlt wurde die Auslandsnummer",
        async () => {
          assert.equal((await tenantAusStore(srv, BOOTSTRAP_TENANT_ID))?.timezone, OWNER_TZ);
          assert.equal((await ownCalls(srv))[0].to, CALLEE_NUMBER);
        },
      );

      await ctx.test(
        "Positiv-Kontrolle: das Anliegen findet der Sucher im Agenten-Material",
        () => {
          assert.ok(
            enthaelt(material, OBJECTIVE),
            `der Sucher findet nicht einmal das Anliegen - Material: ${material}`,
          );
        },
      );

      await ctx.test("die Zeitzone des Auftraggebers erreicht den Agenten", () => {
        assert.notEqual(
          OWNER_TZ,
          DEFAULT_TIMEZONE,
          "Wache: waere die Zone des Auftraggebers der Festwert, bewiese ihr Fund nichts",
        );
        assert.ok(
          enthaelt(material, OWNER_TZ),
          `die Zeitzone des Auftraggebers (${OWNER_TZ}, am Tenant gesetzt) erreicht den Agenten NICHT - er terminiert nach dem Festwert der Agenten-Konfiguration (Europe/Berlin), egal wo der Auftraggeber sitzt. Material: ${material}`,
        );
      });

      await ctx.test(
        "die Zeitzone des Angerufenen erreicht den Agenten und ist von der des Auftraggebers unterscheidbar",
        () => {
          assert.notEqual(
            CALLEE_TZ,
            OWNER_TZ,
            "Wache: mit zwei gleichen Zonen misst dieser Fall nichts - er kann dann nicht zeigen, dass BEIDE mitreisen",
          );
          assert.notEqual(
            CALLEE_TZ,
            DEFAULT_TIMEZONE,
            `Wache: die Zone der Gegenstelle ist der Festwert - fuer ${CALLEE_NUMBER} laesst sich kein Land ableiten (countryForE164 -> null, z.B. jede +1-Nummer), timezoneForCountry faellt auf den Default zurueck und der Fund bewiese nichts`,
          );
          assert.ok(
            enthaelt(material, CALLEE_TZ),
            `die Zeitzone des Angerufenen (${CALLEE_TZ}, aus dem Land der gewaehlten Nummer ${CALLEE_NUMBER}) erreicht den Agenten NICHT - er kann eine genannte Uhrzeit nicht in die Zeit des Auftraggebers umrechnen und sagt einen Termin zu, den beide Seiten verschieden verstehen. Material: ${material}`,
          );
        },
      );

      await ctx.test("das heutige Datum erreicht den Agenten", () => {
        const kandidaten = [...heuteIn(OWNER_TZ), ...heuteIn(CALLEE_TZ)];
        assert.ok(
          kandidaten.some((datum) => enthaelt(material, datum)),
          `kein heutiges Datum im Agenten-Material - der Agent verhandelt Termine ohne zu wissen, welcher Tag ist, und kann "naechsten Donnerstag" nicht aufloesen. Gesucht (eine Schreibweise genuegt): ${kandidaten.join(" | ")}. Material: ${material}`,
        );
      });
    },
  );
});

const HYPOTHESE_NUMMER = "+12125550147";
const HYPOTHESE_ZONE = "America/New_York";
const OHNE_ZONE_NUMMER = "+18005550147";
const GENANNTE_ZONE = /[A-Z][A-Za-z]+\/[A-Z][A-Za-z]+|(?:Eastern|Central|Mountain|Arizona|Pacific|Hawaii) time/;

async function usLauf(nummer) {
  return withVorspann(
    { seed: seedOwner({ timezone: OWNER_TZ }), ownerNumber: TELNYX_TEST_OWNER_NUMBER },
    async ({ srv }) => {
      const inhalt = await vorspannInit(srv, null, { to: nummer });
      assert.equal((await ownCalls(srv))[0].to, nummer, "Vorbedingung: gewaehlt wurde die US-Nummer");
      return { material: agentMaterial(inhalt), calleeTimezone: inhalt.dynamic_variables.callee_timezone };
    },
  );
}

test("EL-START T8: die aus der Vorwahl abgeleitete Zone des Angerufenen erreicht den Agenten", async (ctx) => {
  const { material, calleeTimezone } = await usLauf(HYPOTHESE_NUMMER);

  await ctx.test("Positiv-Kontrolle: das Anliegen findet der Sucher im Agenten-Material", () => {
    assert.ok(
      enthaelt(material, OBJECTIVE),
      `der Sucher findet nicht einmal das Anliegen - Material: ${material}`,
    );
  });

  await ctx.test("Wache: ein Fund der Hypothese kann nur aus der Vorwahl stammen", () => {
    assert.notEqual(
      HYPOTHESE_ZONE,
      DEFAULT_TIMEZONE,
      "Wache: waere die Hypothese der Festwert, bewiese ihr Fund nichts",
    );
    assert.notEqual(
      HYPOTHESE_ZONE,
      OWNER_TZ,
      "Wache: waere die Hypothese die Zone des Auftraggebers, koennte der Fund aus owner_timezone stammen",
    );
    assert.equal(
      countryForE164(HYPOTHESE_NUMMER),
      null,
      `Wache: fuer ${HYPOTHESE_NUMMER} liefert die Land-Ableitung bewusst nichts (+1, Owner-Entscheidung E2) - die Zone kann nur ueber die Vorwahl entstehen, nicht ueber den Weg, den T7 pinnt`,
    );
  });

  await ctx.test("die Hypothese erreicht den Agenten", () => {
    assert.ok(
      calleeTimezone.includes(HYPOTHESE_ZONE),
      `die aus der Vorwahl 212 abgeleitete Zone (${HYPOTHESE_ZONE}) erreicht den Agenten NICHT - er verhandelt mit einem Anrufer in New York, ohne dessen Zone auch nur zu vermuten, und der Auftraggeber erfaehrt die Verwechslung erst, wenn er vor verschlossener Tuer steht. callee_timezone: ${calleeTimezone}`,
    );
  });

  await ctx.test("der Agent bekommt den gesprochenen Zonennamen, um die Vermutung bestaetigen zu lassen", () => {
    assert.ok(calleeTimezone.includes("Eastern time"), `"Eastern time" fehlt in callee_timezone: ${calleeTimezone}`);
  });
});

test("EL-START T8 (Fallback): verraet die Vorwahl keine Zone, wird dem Agenten auch keine genannt", async (ctx) => {
  const { material, calleeTimezone } = await usLauf(OHNE_ZONE_NUMMER);

  await ctx.test("Positiv-Kontrolle: das Anliegen findet der Sucher im Agenten-Material", () => {
    assert.ok(
      enthaelt(material, OBJECTIVE),
      `der Sucher findet nicht einmal das Anliegen - Material: ${material}`,
    );
  });

  await ctx.test(
    "Wache: fuer diese Nummer steht keine Zone fest - und es wird auch keine behauptet",
    () => {
      assert.equal(
        countryForE164(OHNE_ZONE_NUMMER),
        null,
        `Wache: ${OHNE_ZONE_NUMMER} muss unableitbar bleiben, sonst misst dieser Fall den Fallback nicht`,
      );
      assert.equal(
        enthaelt(material, HYPOTHESE_ZONE),
        false,
        `fuer eine Nummer ohne feststellbare Zone steht ${HYPOTHESE_ZONE} im Material - es wurde eine Zone erfunden. Material: ${material}`,
      );
      assert.doesNotMatch(calleeTimezone, GENANNTE_ZONE, "callee_timezone nennt eine Zone, obwohl keine bekannt ist");
    },
  );
});
