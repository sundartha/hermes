import assert from "node:assert/strict";
import test from "node:test";

import { LOCALES } from "../../src/i18n/locales.ts";
import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { TELNYX_TEST_OWNER_NUMBER, seedState } from "../helpers.js";
import { AGENT_DATEIEN } from "../helpers/el-vorlage-variablen.mjs";
import { OBJECTIVE, agentMaterial, materialMitAgentDatei, vorspannInit, withVorspann } from "../helpers/vorspann-init-material.js";

function seedOwner(tenantOverrides = {}) {
  return seedState({
    tenants: [{ id: BOOTSTRAP_TENANT_ID, status: "active", ...tenantOverrides }],
  });
}

const ownCalls = async (srv) => (await srv.leseSpeicher()).calls.filter((call) => call.goal === OBJECTIVE);

const LEER = "";

const VERBOT_ZEIT = "nicht vor 10 Uhr";
const VERBOT_PREIS = "hoechstens 40 Euro";
const VERBOT_ANZAHLUNG = "keine Anzahlung zusagen";
const VERBOTE = Object.freeze([VERBOT_ZEIT, VERBOT_PREIS, VERBOT_ANZAHLUNG]);
const CONSTRAINTS = `${VERBOT_ZEIT}, ${VERBOT_PREIS}, ${VERBOT_ANZAHLUNG}`;

const KONTEXT_BEZIEHUNG = "Stammkunde seit drei Jahren, Duzen ist ueblich";
const KONTEXT_ERGEBNIS = "ein fest zugesagter Termin am Donnerstagvormittag";
const KONTEXT = Object.freeze({
  summary: "Der Auftraggeber braucht einen Herrenhaarschnitt vor seiner Reise am Freitag.",
  recipient_relationship: KONTEXT_BEZIEHUNG,
  desired_outcome: KONTEXT_ERGEBNIS,
});

const enthaelt = (material, wortlaut) => material.toLowerCase().includes(wortlaut.toLowerCase());

test("EL-START T6: die harten Verbote und der Kontext des Auftrags erreichen den Agenten des Anbieters", async (ctx) => {
  await withVorspann(
    {
      env: { ASSISTANT_CONTEXT_ENABLED: "true" },
      seed: seedOwner(),
      ownerNumber: TELNYX_TEST_OWNER_NUMBER,
    },
    async ({ srv }) => {
      const inhalt = await vorspannInit(srv, null, { constraints: CONSTRAINTS, context: KONTEXT });
      const material = agentMaterial(inhalt);

      await ctx.test("Vorbedingung: Verbote und Kontext stehen am Call-Datensatz", async () => {
        const call = (await ownCalls(srv))[0];
        assert.ok(call, "kein Call-Datensatz angelegt");
        assert.equal(call.constraints, CONSTRAINTS, "die Verbote kommen nicht einmal am Record an");
        assert.equal(call.context?.desired_outcome, KONTEXT_ERGEBNIS);
        assert.equal(call.context?.recipient_relationship, KONTEXT_BEZIEHUNG);
      });

      await ctx.test(
        "Positiv-Kontrolle: das Anliegen findet der Sucher im Agenten-Material",
        () => {
          assert.ok(
            enthaelt(material, OBJECTIVE),
            `der Sucher findet nicht einmal das Anliegen - Material: ${material}`,
          );
        },
      );

      await ctx.test("jedes harte Verbot erreicht den Agenten im Wortlaut", () => {
        for (const verbot of VERBOTE)
          assert.ok(
            enthaelt(material, verbot),
            `Verbot "${verbot}" erreicht den Agenten NICHT - weder als dynamische Variable noch als Prompt-Uebersteuerung. Material: ${material}`,
          );
      });

      await ctx.test(
        "das Wunschergebnis und die Beziehung zur Gegenstelle erreichen den Agenten",
        () => {
          assert.ok(
            enthaelt(material, KONTEXT_ERGEBNIS),
            `desired_outcome erreicht den Agenten NICHT - er verhandelt ohne Ziel. Material: ${material}`,
          );
          assert.ok(
            enthaelt(material, KONTEXT_BEZIEHUNG),
            `recipient_relationship erreicht den Agenten NICHT - er spricht einen Stammkunden an wie einen Fremden. Material: ${material}`,
          );
        },
      );
    },
  );
});

const EN_PROMPT = LOCALES.en.prompt;
const VORRANG_SATZ = EN_PROMPT.mandate.constraintsPrecedence.trim();

async function vorrangLauf(auftrag) {
  return withVorspann(
    { seed: seedOwner(), ownerNumber: TELNYX_TEST_OWNER_NUMBER },
    async ({ srv }) => {
      const inhalt = await vorspannInit(srv, null, auftrag);
      const materialien = AGENT_DATEIEN.map((datei) => [datei, materialMitAgentDatei(inhalt, datei)]);
      return { variablen: inhalt.dynamic_variables, materialien };
    },
  );
}

test("EL-START T6 (Vorrang): der Vorrang-Satz erreicht den Agenten nur zusammen mit den Verboten", async (ctx) => {
  await ctx.test("ohne Verbote: kein Vorrang-Satz im Material, constraints leer", async () => {
    const { variablen, materialien } = await vorrangLauf({});
    assert.equal(
      variablen.constraints,
      LEER,
      `ohne Verbote traegt {{constraints}} den leeren String - nicht Text, nicht undefined (eine vom Prompt referenzierte, aber nicht gelieferte Variable bricht das Gespraech stumm ab): ${JSON.stringify(variablen.constraints)}`,
    );
    for (const [datei, material] of materialien)
      assert.ok(
        !enthaelt(material, VORRANG_SATZ),
        `${datei}: der Agent bekommt den Vorrang von Verboten zugesagt, die dieser Auftrag nicht hat - er kann sich daraufhin Grenzen ausdenken oder sein Mandat abschwaechen. Material: ${material}`,
      );
  });

  await ctx.test("mit Verboten: derselbe Sucher findet ihn (Positiv-Kontrolle)", async () => {
    const { materialien } = await vorrangLauf({ constraints: CONSTRAINTS });
    for (const [datei, material] of materialien)
      assert.ok(
        enthaelt(material, VORRANG_SATZ),
        `${datei}: die Verbote reisen ohne ihren Vorrang - aus "entscheide frei, aber hoechstens 40 Euro" wird am Anbieter wieder "entscheide frei". Material: ${material}`,
      );
  });
});

const MANDAT_SPIELRAUM = "Termin an jedem Werktag zwischen 9 und 12 Uhr, bis 60 Euro";
const MANDAT_REIHENFOLGE = "zuerst Donnerstagvormittag, sonst Freitag, sonst naechste Woche";
const MANDAT = Object.freeze({
  decide_freely: MANDAT_SPIELRAUM,
  fallback_order: MANDAT_REIHENFOLGE,
});

test("EL-START T6 (Mandat): die Ermaechtigung und die Ausweich-Reihenfolge erreichen den Agenten des Anbieters", async (ctx) => {
  await withVorspann(
    { seed: seedOwner(), ownerNumber: TELNYX_TEST_OWNER_NUMBER },
    async ({ srv }) => {
      const material = agentMaterial(await vorspannInit(srv, null, { mandate: MANDAT }));

      await ctx.test("Vorbedingung: das Mandat steht am Call-Datensatz", async () => {
        const call = (await ownCalls(srv))[0];
        assert.ok(call, "kein Call-Datensatz angelegt");
        assert.equal(call.mandate?.decide_freely, MANDAT_SPIELRAUM);
        assert.equal(call.mandate?.fallback_order, MANDAT_REIHENFOLGE);
      });

      await ctx.test(
        "Positiv-Kontrolle: das Anliegen findet der Sucher im Agenten-Material",
        () => {
          assert.ok(
            enthaelt(material, OBJECTIVE),
            `der Sucher findet nicht einmal das Anliegen - Material: ${material}`,
          );
        },
      );

      await ctx.test("die Ermaechtigung erreicht den Agenten im Wortlaut", () => {
        assert.ok(
          enthaelt(material, MANDAT_SPIELRAUM),
          `der Spielraum ("${MANDAT_SPIELRAUM}") erreicht den Agenten NICHT - der Vorlagen-Prompt liest ein leeres {{mandate}} als "KEIN Mandat", der Agent sagt nichts zu und nimmt nur eine Nachricht auf. Material: ${material}`,
        );
      });

      await ctx.test("die Ausweich-Reihenfolge erreicht den Agenten im Wortlaut", () => {
        assert.ok(
          enthaelt(material, MANDAT_REIHENFOLGE),
          `die Ausweich-Reihenfolge ("${MANDAT_REIHENFOLGE}") erreicht den Agenten NICHT - er probiert von sich aus keine Alternative und bricht beim ersten Nein ab. Material: ${material}`,
        );
      });
    },
  );
});

const MANDATSTEXT_AM_TELEFON = `${MANDAT_SPIELRAUM} ${MANDAT_REIHENFOLGE}
You do NOT book appointments firmly. An appointment request your LEEWAY covers, you commit to yourself and do NOT additionally hand off as a message. For every other appointment request, what is stated under OUTSIDE YOUR LEEWAY applies.`;

for (const [fall, mandate] of [
  ["ohne das entfallene Feld on_out_of_scope", MANDAT],
  ["mit dem entfallenen Feld on_out_of_scope", { ...MANDAT, on_out_of_scope: "accept_best" }],
]) {
  test(`EL-START T6 (Mandatstext): der Agent bekommt ${fall} genau Spielraum, Reihenfolge und Buchungs-Grenze`, async () => {
    const { variablen } = await vorrangLauf({ mandate });
    assert.equal(variablen.mandate, MANDATSTEXT_AM_TELEFON);
  });
}

const BRIEFING_KERN =
  "Petra schneidet ihm seit Jahren die Haare, bezahlt wird immer bar, und er kommt lieber vormittags.";
const BRIEFING = `Aus dem bisherigen Chat: ${BRIEFING_KERN}`;

test("EL-START T9: das Briefing des Auftraggebers erreicht den Agenten des Anbieters", async (ctx) => {
  await withVorspann(
    { seed: seedOwner(), ownerNumber: TELNYX_TEST_OWNER_NUMBER },
    async ({ srv }) => {
      const inhalt = await vorspannInit(srv, null, { briefing: BRIEFING });
      const material = agentMaterial(inhalt);

      await ctx.test("Vorbedingung: das Briefing steht am Call-Datensatz", async () => {
        const call = (await ownCalls(srv))[0];
        assert.ok(call, "kein Call-Datensatz angelegt");
        assert.equal(call.briefing, BRIEFING, "das Briefing kommt nicht einmal am Record an");
      });

      await ctx.test(
        "Positiv-Kontrolle: das Anliegen findet der Sucher im Agenten-Material",
        () => {
          assert.ok(
            enthaelt(material, OBJECTIVE),
            `der Sucher findet nicht einmal das Anliegen - Material: ${material}`,
          );
        },
      );

      for (const datei of AGENT_DATEIEN) {
        await ctx.test(`${datei}: der Wortlaut des Briefings erreicht den Agenten`, () => {
          assert.ok(
            enthaelt(materialMitAgentDatei(inhalt, datei), BRIEFING_KERN),
            `das Briefing ("${BRIEFING_KERN}") erreicht den Agenten NICHT - weder als dynamische Variable noch ueber den gerenderten Vorlagen-Prompt. Es steht am Call-Datensatz und wird von diesem Weg nie gelesen: der Agent fuehrt das Gespraech ohne den Hintergrund, den der Auftraggeber ihm ausdruecklich mitgegeben hat. Material: ${materialMitAgentDatei(inhalt, datei)}`,
          );
        });
      }
    },
  );
});

const LISTENSTRICH = /^-\s+/;
const buchungsgrenze = (baustein) => baustein.replace(LISTENSTRICH, "");
const BUCHUNG_OHNE_MANDAT = buchungsgrenze(EN_PROMPT.boundaries.noBooking);
const BUCHUNG_MIT_MANDAT = buchungsgrenze(EN_PROMPT.boundaries.noBookingWithMandate);
const WEICHE_SPIELRAUM = "Termin an jedem Werktag zwischen 14 und 17 Uhr, bis 80 Euro";

test("EL-START T10: die Buchungs-Grenze des Agenten folgt dem Mandat DIESES Anrufs", async (ctx) => {
  await ctx.test("Wache: die beiden Bausteine sind gegeneinander unterscheidbar", () => {
    assert.notEqual(
      BUCHUNG_MIT_MANDAT,
      BUCHUNG_OHNE_MANDAT,
      "Wache: der Bestand fuehrt zwei verschiedene Buchungs-Grenzen - sind sie gleich geworden, gibt es keine Weiche mehr zu stellen",
    );
    assert.ok(
      !enthaelt(BUCHUNG_MIT_MANDAT, BUCHUNG_OHNE_MANDAT) &&
        !enthaelt(BUCHUNG_OHNE_MANDAT, BUCHUNG_MIT_MANDAT),
      "Wache: keiner der beiden Saetze darf den anderen enthalten, sonst bestuende ein einziger statischer Text beide Laeufe",
    );
  });

  await ctx.test(
    "ohne Mandat: die OHNE-Mandat-Grenze erreicht den Agenten, die MIT-Variante nicht",
    async () => {
      const { materialien } = await vorrangLauf({});
      for (const [datei, material] of materialien) {
        assert.ok(
          enthaelt(material, OBJECTIVE),
          `${datei}: Positiv-Kontrolle: der Sucher findet nicht einmal das Anliegen - Material: ${material}`,
        );
        assert.ok(
          enthaelt(material, BUCHUNG_OHNE_MANDAT),
          `${datei}: ohne Mandat fehlt dem Agenten die Buchungs-Grenze des Bestands ("${BUCHUNG_OHNE_MANDAT}") - was er stattdessen liest, ist ein statischer Vorlagen-Satz, der pro Anruf nicht wechseln kann. Material: ${material}`,
        );
        assert.ok(
          !enthaelt(material, BUCHUNG_MIT_MANDAT),
          `${datei}: der Agent bekommt ohne jedes Mandat die MIT-Mandat-Grenze zugesagt ("was dein Spielraum deckt, sagst du selbst zu") - er sagt dann etwas verbindlich zu, wozu ihn niemand ermaechtigt hat. Material: ${material}`,
        );
      }
    },
  );

  await ctx.test(
    "mit decide_freely: die MIT-Mandat-Grenze erreicht den Agenten, die OHNE-Variante nicht",
    async () => {
      const { variablen, materialien } = await vorrangLauf({
        mandate: { decide_freely: WEICHE_SPIELRAUM },
      });
      assert.ok(
        enthaelt(variablen.mandate, WEICHE_SPIELRAUM),
        `Vorbedingung: der Spielraum reist nicht einmal als Wert mit - {{mandate}}=${JSON.stringify(variablen.mandate)}`,
      );
      for (const [datei, material] of materialien) {
        assert.ok(
          enthaelt(material, BUCHUNG_MIT_MANDAT),
          `${datei}: der Auftraggeber hat den Agenten ausdruecklich entscheiden lassen ("${WEICHE_SPIELRAUM}"), aber die Buchungs-Grenze wechselt nicht mit ("${BUCHUNG_MIT_MANDAT}") - der Agent liest sein Mandat und daneben die Anweisung, trotzdem nur eine Nachricht aufzunehmen. Material: ${material}`,
        );
        assert.ok(
          !enthaelt(material, BUCHUNG_OHNE_MANDAT),
          `${datei}: neben dem Mandat steht weiterhin die OHNE-Mandat-Grenze - zwei Saetze, die einander widersprechen, und welcher gewinnt, entscheidet der Anruf. Material: ${material}`,
        );
      }
    },
  );
});
