import assert from "node:assert/strict";
import { test } from "node:test";

import { elevenlabsOutbound } from "../../src/elevenlabs/registry.ts";
import { pinCallMitZeile, sendeAnrufstart } from "../helpers/elevenlabs-anrufstart-attrappe.mjs";

const { makeElevenLabsOutbound } = elevenlabsOutbound();

const OFFENE_RUECKFRAGE = {
  id: "c0",
  seq: 0,
  questions: ["Welcher Werktag passt?", "  ", "Ist Abholung erlaubt?"],
  status: "open",
  askedAt: "2026-01-01T09:58:00.000Z",
  answeredAt: null,
  answeredFacts: 0,
};

const OHNE_ANGABEN = { constraints: null, context: null, briefing: null, mandate: null };

const FAELLE = [
  {
    fall: "Verbote stehen mit ihrem Vorrang vor dem Spielraum in einem eigenen Absatz",
    variable: "constraints",
    auftrag: { constraints: "  hoechstens 40 Euro zusagen " },
    liest: "\nCONSTRAINTS: hoechstens 40 Euro zusagen\nThe CONSTRAINTS always take precedence over your leeway.",
  },
  { fall: "Ein Verbot aus Leerzeichen gilt als keines", variable: "constraints", auftrag: { constraints: "   " }, liest: "" },
  {
    fall: "Spielraum und Ausweich-Reihenfolge stehen vor der Grenze für Zusagen",
    variable: "mandate",
    auftrag: { mandate: { decide_freely: "bis 60 Euro", fallback_order: "sonst Freitag" } },
    liest:
      "bis 60 Euro sonst Freitag\nYou do NOT book appointments firmly. An appointment request your LEEWAY covers, you commit to yourself and do NOT additionally hand off as a message. For every other appointment request, what is stated under OUTSIDE YOUR LEEWAY applies.",
  },
  {
    fall: "Eine Ausweich-Reihenfolge allein erlaubt keine Zusage",
    variable: "mandate",
    auftrag: { mandate: { fallback_order: "sonst Freitag" } },
    liest:
      "sonst Freitag\nYou do NOT book appointments firmly. You take an appointment request down as a message with all details: day, time, and how long it's valid.",
  },
  {
    fall: "Der volle Hintergrund nennt Briefing, Anlass, Beziehung, Wunschergebnis und Eckdaten in dieser Reihenfolge und lässt leere Eckdaten weg",
    variable: "background",
    auftrag: {
      briefing: "Kunde hat bereits zweimal angerufen.",
      context: {
        summary: "Rueckruf wegen Reklamation",
        recipient_relationship: "Kundendienst",
        desired_outcome: "Ersatztermin",
        key_facts: ["Vertragsnummer 123", "  ", " bereits einmal verschoben "],
      },
    },
    liest: `
BACKGROUND (for your information only):
BRIEFING: Kunde hat bereits zweimal angerufen.
- What it's about: Rueckruf wegen Reklamation
- Relationship to the person being called: Kundendienst
- Desired outcome: Ersatztermin
- Key facts: Vertragsnummer 123; bereits einmal verschoben
This background is for you; only pass on what the task requires.`,
  },
  { fall: "Ohne Angaben gibt es keinen Hintergrund", variable: "background", auftrag: {}, liest: "" },
  {
    fall: "Offene Fragen, zu denen der Agent den Auftraggeber fragen darf, holt er mit get_consult",
    variable: "background",
    auftrag: { consults: [OFFENE_RUECKFRAGE] },
    rueckfrageErlaubt: true,
    liest: `
BACKGROUND (for your information only):
Open question to your principal, still unanswered: Welcher Werktag passt?; Ist Abholung erlaubt?. Before you say any content that depends on the answer, call get_consult once; if that brings nothing, say openly that this content is still missing and do not make anything up.
This background is for you; only pass on what the task requires.`,
  },
  {
    fall: "Offene Fragen, zu denen der Agent nicht nachfragen darf, nennt er als fehlend",
    variable: "background",
    auftrag: { consults: [OFFENE_RUECKFRAGE] },
    rueckfrageErlaubt: false,
    liest: `
BACKGROUND (for your information only):
Open question to your principal, still unanswered: Welcher Werktag passt?; Ist Abholung erlaubt?. Your principal could not be asked this; say openly that this content is missing and do not make anything up.
This background is for you; only pass on what the task requires.`,
  },
  {
    fall: "Eine nur aus der Vorwahl vermutete Zeitzone lässt er sich bestätigen, bevor er eine Uhrzeit nennt",
    variable: "callee_timezone",
    auftrag: { to: "+12125550147" },
    liest:
      '\nThe person you are calling is probably in the America/New_York time zone. That is an assumption derived from their area code, it is not confirmed, and it may be wrong. Before you name any specific time, confirm it in one short sentence, for example: "I have you down as Eastern time - is that right?" Once they have confirmed it, convert every time you agree between those two zones and say which zone you mean.',
  },
  {
    fall: "Bei unbekannter Zeitzone rät er keine und nennt keine Uhrzeit",
    variable: "callee_timezone",
    auftrag: { to: "+18005550147" },
    liest:
      '\nYou do not know which time zone the person you are calling is in, and you must not guess one. Never name an absolute time while the zone is unknown - no specific time, no clock time. Stay vague instead ("tomorrow morning") and let them name the exact time; then repeat it back together with the time zone they used.',
  },
];

for (const { fall, variable, auftrag, rueckfrageErlaubt = false, liest } of FAELLE)
  test(`Der Agent liest den Auftrag im Wortlaut: ${fall}`, async () => {
    const variablen = await sendeAnrufstart({
      makeElevenLabsOutbound,
      consultAllowedForCall: () => rueckfrageErlaubt,
      call: { ...pinCallMitZeile(), ...OHNE_ANGABEN, ...auftrag },
    });

    assert.equal(variablen[variable], liest);
  });
