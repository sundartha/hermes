import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { satzAusAuftrag } from "../helpers/begruessungssatz.js";

import { timezoneForCountry } from "../../src/geo/resolve.ts";
import { LOCALES } from "../../src/i18n/locales.ts";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { DEFAULT_TIMEZONE } from "../../src/begriffe/sprache-zeit.ts";
import { countryForE164 } from "../../src/begriffe/rufnummern.ts";
import { TELNYX_TEST_OWNER_NUMBER, TELNYX_TEST_PEER_NUMBER, seedState } from "../helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { starteHermesAufPglite } from "../pg-helpers.js";
import { initInhaltAufPglite } from "./init-inhalt-pglite.js";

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
  const srv = await starteHermesAufPglite({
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
  return initInhaltAufPglite(srv, { callId: JSON.parse(antwort).callId });
}

const ownCalls = async (srv) => (await srv.leseSpeicher()).calls.filter((call) => call.goal === OBJECTIVE);

const TEMPLATE_PATH = "elevenlabs/agent_configs/outbound-agent.template.json";
const EROEFFNUNG_VARIABLE = "{{eroeffnung}}";

test("EL-START T5 (c, Mechanismus, gruen): first_message der Agenten-Vorlage ist nur die Variable eroeffnung", () => {
  const vorlage = JSON.parse(readFileSync(TEMPLATE_PATH, "utf8"));
  const agent = vorlage.agent.conversation_config.agent;
  assert.equal(
    agent.first_message,
    EROEFFNUNG_VARIABLE,
    "first_message traegt nur die Variable eroeffnung; den Satz mit dem KI-Hinweis bildet der Code je Anruf (Issue 3735)",
  );
  assert.equal(
    agent.language,
    "en",
    "Sprache des Agenten und Sprache des Satzes gehoeren zusammen",
  );
});

test("EL-START T5 (e, Mechanismus, gruen): jede Sprache mit kuratiertem Offenlegungssatz hat ein Preset mit GENAU diesem Satz - und keine andere hat einen", () => {
  const vorlage = JSON.parse(readFileSync(TEMPLATE_PATH, "utf8"));
  const conversationConfig = vorlage.agent.conversation_config;
  const presets = conversationConfig.language_presets;
  const basisSprache = conversationConfig.agent.language;

  const ersterSatzVon = (preset) => preset?.overrides?.agent?.first_message ?? null;

  for (const sprache of Object.keys(LOCALES)) {
    if (sprache === basisSprache) continue;
    assert.ok(
      presets[sprache],
      `LOCALES fuehrt einen Offenlegungssatz fuer "${sprache}", die Vorlage aber kein language_preset - ein Angerufener dieser Sprache hoert dann den ${basisSprache}-Satz`,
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

test("GQ-E1-05: der statische Rahmen ist allein die Variable eroeffnung", () => {
  const vorlage = JSON.parse(readFileSync(TEMPLATE_PATH, "utf8"));
  const conversationConfig = vorlage.agent.conversation_config;

  assert.equal(conversationConfig.agent.first_message, EROEFFNUNG_VARIABLE);
  for (const preset of Object.values(conversationConfig.language_presets)) {
    const satz = preset?.overrides?.agent?.first_message ?? null;
    if (satz !== null) assert.equal(satz, EROEFFNUNG_VARIABLE);
  }
});

const PLATZHALTER = /\{\{\s*([A-Za-z0-9_]+)\s*\}\}/g;
const LEER = "";
const rendern = (satz, variablen) =>
  satz.replace(PLATZHALTER, (treffer, name) => String(variablen[name] ?? LEER));

const OFFENLEGUNG_UNTERBRECHUNG = Object.freeze([
  Object.freeze({
    feld: "disable_first_message_interruptions",
    vorlagePfad: "agent.conversation_config.agent.disable_first_message_interruptions",
    livePfad: "conversation_config.agent.disable_first_message_interruptions",
    soll: true,
    schemaBeleg:
      "openapi.json des Anbieters, gelesen 2026-08-18: Body_Create_Agent_v1_convai_agents_create_post.conversation_config -> ConversationalConfigAPIModel-Input.agent -> AgentConfigAPIModel-Input.disable_first_message_interruptions; boolean, Default false",
    zweck:
      "sperrt die Unterbrechung fuer den ERSTEN Satz und nur fuer ihn - ohne ihn bricht ein Huster auf der Leitung die Offenlegung ab, und Artikel 50 EU AI Act haengt an ihr",
  }),
  Object.freeze({
    feld: "transcribe_on_disabled_interruptions",
    vorlagePfad: "agent.conversation_config.turn.transcribe_on_disabled_interruptions",
    livePfad: "conversation_config.turn.transcribe_on_disabled_interruptions",
    soll: false,
    schemaBeleg:
      "openapi.json des Anbieters, gelesen 2026-08-18: Body_Create_Agent_v1_convai_agents_create_post.conversation_config -> ConversationalConfigAPIModel-Input.turn -> TurnConfig.transcribe_on_disabled_interruptions; boolean, Default false",
    zweck:
      "verwirft, was waehrend des gesperrten Zuges erkannt wird - mit true kam ein Phantom-Zug der Anbieter-Erkennung als echter User-Zug beim Modell an und kippte den Anruf in eine fremde Sprache (2026-09-04, s. tasks/UEBERGABE-SPRACHDEFEKT.md)",
  }),
]);

const blattAnPfad = (wurzel, pfad) =>
  pfad.split(".").reduce((knoten, teil) => (knoten == null ? undefined : knoten[teil]), wurzel);

test("EL-START T5 (f, Mechanismus): die Offenlegung ist gegen Unterbrechung gesichert - SOLL in der Vorlage UND vom Drift-Waechter bewacht", () => {
  const vorlage = JSON.parse(readFileSync(TEMPLATE_PATH, "utf8"));
  const besitzFelder = vorlage._besitz?.felder ?? [];
  assert.ok(
    besitzFelder.length > 0,
    "die Besitz-Erklaerung der Vorlage ist leer - dann prueft die zweite Haelfte unten nichts",
  );

  for (const { feld, vorlagePfad, livePfad, soll, schemaBeleg, zweck } of OFFENLEGUNG_UNTERBRECHUNG) {
    assert.equal(
      blattAnPfad(vorlage, vorlagePfad),
      soll,
      `${TEMPLATE_PATH}: ${vorlagePfad} steht nicht auf ${soll}. Das Feld ${zweck}. Ohne SOLL-Wert in der Vorlage gibt es nichts, was ein Push an den Agenten bringen und der Drift-Waechter verteidigen koennte.`,
    );

    const eintrag = besitzFelder.find((kandidat) => kandidat.feld === feld);
    assert.ok(
      eintrag,
      `${TEMPLATE_PATH}: _besitz.felder fuehrt keinen Eintrag "${feld}". Der Wert steht dann zwar in der Vorlage, aber npm run elevenlabs:drift sieht am Live-Agenten nie hin - ein Zuruecksetzen im Dashboard bliebe unbemerkt.`,
    );
    assert.equal(
      eintrag.art,
      "wert",
      `${feld}: nur art "wert" vergleicht genau ein Blatt je Seite - jede andere Art wuerde hier etwas anderes messen als den Schalter selbst`,
    );
    assert.deepEqual(
      eintrag.vorlage,
      [vorlagePfad],
      `${feld}: der besessene VORLAGEN-Pfad zeigt woandershin als der Wert oben - der Waechter verteidigt dann eine Stelle, die niemand setzt`,
    );
    assert.deepEqual(
      eintrag.live,
      [livePfad],
      `${feld}: der besessene LIVE-Pfad weicht vom Anbieter-Schema ab (${schemaBeleg}) - ein Waechter, der ins Nichts sieht, wird nie rot`,
    );
    assert.equal(
      eintrag.ausgenommen,
      undefined,
      `${feld} traegt eine Ausnahme. Eine Ausnahme sagt dem Push "nicht von selbst geradebiegen" - bei einem Feld, an dem Artikel 50 EU AI Act haengt, ist das keine Entscheidung, die still in der Besitz-Liste stehen darf.`,
    );
  }
});

function stringBlaetter(wert) {
  if (typeof wert === "string") return [wert];
  if (!wert || typeof wert !== "object") return [];
  return Object.values(wert).flatMap(stringBlaetter);
}

function agentMaterial(inhalt) {
  return stringBlaetter([inhalt.dynamic_variables, inhalt.conversation_config_override]).join("\n");
}

const enthaelt = (material, wortlaut) => material.toLowerCase().includes(wortlaut.toLowerCase());

function vorlagenPrompt() {
  const vorlage = JSON.parse(readFileSync(TEMPLATE_PATH, "utf8"));
  const agent = vorlage.agent.conversation_config.agent;
  return agent.prompt.prompt;
}

const materialMitVorlage = (inhalt) =>
  [agentMaterial(inhalt), rendern(vorlagenPrompt(), inhalt.dynamic_variables)].join("\n");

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
const OHNE_ZONE_NUMMER = "+15555550147";

const ANNAHME_MARKER = Object.freeze([
  "assum",
  "likely",
  "probabl",
  "guess",
  "may be wrong",
  "might be wrong",
  "not confirmed",
  "unconfirmed",
  "hypothes",
  "area code",
  "suggest",
]);
const BESTAETIGUNG_MARKER = Object.freeze([
  "confirm",
  "is that right",
  "is that correct",
  "double-check",
  "verify",
  "check that with them",
]);
const VORHER_MARKER = Object.freeze([
  "before you name",
  "before naming",
  "before you give",
  "before you state",
  "before you say",
  "before you agree",
  "before you mention",
  "before you propose",
  "before any",
  "first confirm",
]);
const ZEIT_WORT = Object.freeze(["absolute time", "specific time", "exact time", "clock time"]);
const VERBOT_WORT = Object.freeze(["do not", "don't", "never", "avoid"]);
const GEGENSEITE_MARKER = Object.freeze([
  "let them name",
  "let them say",
  "let them suggest",
  "let them propose",
  "let them tell you",
  "let the other party name",
  "let the other party say",
  "let the other person name",
  "let the other person say",
  "ask them to name",
  "ask them what time",
  "ask them which time",
  "have them name",
  "have them propose",
]);

const FENSTER_ZEICHEN = 500;

function umfelder(material, anker) {
  const heu = material.toLowerCase();
  const nadel = anker.toLowerCase();
  const treffer = [];
  for (let i = heu.indexOf(nadel); i !== -1; i = heu.indexOf(nadel, i + nadel.length))
    treffer.push(
      material.slice(Math.max(0, i - FENSTER_ZEICHEN), i + nadel.length + FENSTER_ZEICHEN),
    );
  return treffer;
}

const enthaeltEines = (text, marker) => marker.some((wort) => enthaelt(text, wort));
const hypotheseUmfelder = (material) => umfelder(material, HYPOTHESE_ZONE);

async function usLauf(nummer) {
  return withVorspann(
    { seed: seedOwner({ timezone: OWNER_TZ }), ownerNumber: TELNYX_TEST_OWNER_NUMBER },
    async ({ srv }) => {
      const inhalt = await vorspannInit(srv, null, { to: nummer });
      assert.equal((await ownCalls(srv))[0].to, nummer, "Vorbedingung: gewaehlt wurde die US-Nummer");
      return materialMitVorlage(inhalt);
    },
  );
}

test("EL-START T8: die aus der Vorwahl abgeleitete Zone des Angerufenen reist als bestaetigungspflichtige Hypothese", async (ctx) => {
  const material = await usLauf(HYPOTHESE_NUMMER);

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
      hypotheseUmfelder(material).length > 0,
      `die aus der Vorwahl 212 abgeleitete Zone (${HYPOTHESE_ZONE}) erreicht den Agenten NICHT - er verhandelt mit einem Anrufer in New York, ohne dessen Zone auch nur zu vermuten, und der Auftraggeber erfaehrt die Verwechslung erst, wenn er vor verschlossener Tuer steht. Material: ${material}`,
    );
  });

  await ctx.test("sie ist sprachlich als ANNAHME gefuehrt, nicht als feststehende Zone", () => {
    assert.ok(
      hypotheseUmfelder(material).some((umfeld) => enthaeltEines(umfeld, ANNAHME_MARKER)),
      `${HYPOTHESE_ZONE} steht als Tatsache im Material - eine Vorwahl-Tabelle stimmt meistens, aber nicht immer (Staaten ueber Zonengrenzen, Arizona ohne Sommerzeit), und "meistens richtig" heisst bei Terminen: still falsche Uhrzeiten. Erwartet wird ein Wort, das den Wert als Annahme kennzeichnet - eines von: ${ANNAHME_MARKER.join(" | ")}. Material: ${material}`,
    );
  });

  await ctx.test(
    "der Agent soll sie in EINEM Satz bestaetigen, BEVOR er eine absolute Uhrzeit nennt",
    () => {
      const umfelderMitZone = hypotheseUmfelder(material);
      assert.ok(
        umfelderMitZone.some((umfeld) => enthaeltEines(umfeld, BESTAETIGUNG_MARKER)),
        `neben der Hypothese steht keine Aufforderung, sie im Gespraech zu bestaetigen - der Angerufene weiss seine Zone, das ist die verlaesslichste Quelle, die es gibt, und es kostet eine Sekunde. Erwartet: eines von ${BESTAETIGUNG_MARKER.join(" | ")}. Material: ${material}`,
      );
      assert.ok(
        umfelderMitZone.some((umfeld) => enthaeltEines(umfeld, VORHER_MARKER)),
        `die Bestaetigung ist nicht VOR die erste absolute Uhrzeit gestellt - bestaetigt der Agent erst hinterher, hat er den Termin bereits in der geratenen Zone zugesagt. Erwartet: eines von ${VORHER_MARKER.join(" | ")}. Material: ${material}`,
      );
    },
  );
});

test("EL-START T8 (Fallback): steht keine Zone fest, nennt der Agent gar keine absolute Uhrzeit", async (ctx) => {
  const material = await usLauf(OHNE_ZONE_NUMMER);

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
        hypotheseUmfelder(material).length,
        0,
        `fuer eine Nummer ohne feststellbare Zone steht ${HYPOTHESE_ZONE} im Material - entweder ist der Bezeichner statisch in die Vorlage getippt (dann ist die Hypothese oben keine), oder es wurde eine Zone erfunden. Material: ${material}`,
      );
    },
  );

  await ctx.test("das Material verbietet die absolute Uhrzeit", () => {
    const umfelderAmZeitwort = ZEIT_WORT.flatMap((wort) => umfelder(material, wort));
    assert.ok(
      umfelderAmZeitwort.some((umfeld) => enthaeltEines(umfeld, VERBOT_WORT)),
      `ohne feststehende Zone fehlt dem Agenten das Verbot, eine absolute Uhrzeit zu nennen - der statische Satz der Vorlage verbietet nur das STILLE Umrechnen und laesst ihm die Uhrzeit. Erwartet: eines von ${ZEIT_WORT.join(" | ")} zusammen mit einem von ${VERBOT_WORT.join(" | ")}. Material: ${material}`,
    );
  });

  await ctx.test("stattdessen nennt die Gegenseite die Uhrzeit", () => {
    assert.ok(
      enthaeltEines(material, GEGENSEITE_MARKER),
      `dem Agenten fehlt die Anweisung, unbestimmt zu sprechen ("tomorrow morning") und die Gegenseite die Uhrzeit nennen zu lassen - ein Verbot ohne Ersatz laesst ihn im Gespraech steckenbleiben, statt lieber unbestimmt als falsch zu sein. Erwartet: eines von ${GEGENSEITE_MARKER.join(" | ")}. Material: ${material}`,
    );
  });
});
