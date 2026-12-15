import { strict as assert } from "node:assert";
import { describe, it } from "node:test";

import { istBlockierend } from "../../scripts/check-elevenlabs-drift.mjs";
import { ladeVorlage } from "../../scripts/lib/elevenlabs-agent-lesen.mjs";
import {
  livePfadeVon,
  besesseneFeldNamen,
  setzeAnPfad,
  vergleicheBesitz,
  wertAnPfad,
} from "../../scripts/lib/elevenlabs-besitz.mjs";

const VORLAGE = ladeVorlage();
const SCHUTZREGELN = "platform_settings.guardrails";
const FOKUS = `${SCHUTZREGELN}.focus.is_enabled`;
const PROMPT_INJEKTION = `${SCHUTZREGELN}.prompt_injection.is_enabled`;
const INHALT = `${SCHUTZREGELN}.content.config`;
const KATEGORIEN_AN = ["sexual", "violence", "harassment", "self_harm", "profanity"];
const KATEGORIEN_AUS = ["religion_or_politics", "medical_and_legal_information"];
const RELIGION_UND_POLITIK = `${INHALT}.religion_or_politics.is_enabled`;
const SOLL_WERTE = new Map([
  [FOKUS, true],
  [PROMPT_INJEKTION, true],
  ...KATEGORIEN_AN.map((kategorie) => [`${INHALT}.${kategorie}.is_enabled`, true]),
  ...KATEGORIEN_AUS.map((kategorie) => [`${INHALT}.${kategorie}.is_enabled`, false]),
]);
const LIVE_SCHWELLE = 0.3;
const ANDERE_SCHWELLE = 0.9;

function liveSchutzregeln({ schwelle = LIVE_SCHWELLE, ausfuehrung = "streaming", aktion = "end_call" } = {}) {
  const config = {};
  for (const kategorie of [...KATEGORIEN_AN, ...KATEGORIEN_AUS]) {
    config[kategorie] = { is_enabled: KATEGORIEN_AN.includes(kategorie), threshold: schwelle };
  }
  return {
    version: "1",
    focus: { is_enabled: true },
    prompt_injection: { is_enabled: true },
    content: { execution_mode: ausfuehrung, trigger_action: { type: aktion }, config },
    moderation: { is_enabled: false },
    custom: { config: { configs: [] } },
  };
}

function liveAgent(schutzregeln) {
  const live = structuredClone(VORLAGE);
  if (schutzregeln === undefined) delete live.platform_settings.guardrails;
  else setzeAnPfad(live, SCHUTZREGELN, schutzregeln);
  return live;
}

function besesseneLivePfade() {
  return besesseneFeldNamen(VORLAGE).flatMap((feld) => livePfadeVon(VORLAGE, feld));
}

function abweichungenAnSchutzregeln(live) {
  const besessen = besesseneLivePfade();
  for (const pfad of SOLL_WERTE.keys()) {
    assert.ok(besessen.includes(pfad), `erwartet: die Vorlage besitzt ${pfad}, damit der Drift-Lauf es vergleicht`);
  }
  const befund = vergleicheBesitz({ vorlage: VORLAGE, live });
  const treffer = befund.abweichungen.filter((abweichung) =>
    abweichung.livePfade.some((pfad) => pfad.startsWith(SCHUTZREGELN)),
  );
  return { befund, treffer };
}

function abweichungAn(treffer, pfad) {
  return treffer.find((abweichung) => abweichung.livePfade.includes(pfad));
}

describe("Drift-Lauf 7656: die Schutzregeln stehen in der Vorlage und werden verglichen", () => {
  it("K10: die Vorlage legt Fokus, Prompt-Injektion und die sieben Inhaltskategorien fest", () => {
    for (const [pfad, soll] of SOLL_WERTE) {
      const treffer = wertAnPfad(VORLAGE, pfad);
      assert.ok(treffer.gefunden, `erwartet: die Vorlage setzt ${pfad}`);
      assert.equal(treffer.wert, soll, `erwartet: ${pfad} steht in der Vorlage auf ${soll}`);
    }
  });

  it("K11: ein Live-Agent mit genau den neun Werten meldet keine Abweichung an den Schutzregeln", () => {
    const { treffer } = abweichungenAnSchutzregeln(liveAgent(liveSchutzregeln()));
    assert.deepEqual(treffer.map((abweichung) => abweichung.zeile), []);
  });

  it("K11: religion_or_politics live eingeschaltet meldet eine blockierende Abweichung mit Feldnamen", () => {
    const live = liveAgent(liveSchutzregeln());
    setzeAnPfad(live, RELIGION_UND_POLITIK, true);
    const { befund, treffer } = abweichungenAnSchutzregeln(live);
    const abweichung = abweichungAn(treffer, RELIGION_UND_POLITIK);
    assert.ok(abweichung, `erwartet: Abweichung an ${RELIGION_UND_POLITIK}`);
    assert.ok(abweichung.zeile.includes(abweichung.feld), abweichung.zeile);
    assert.equal(treffer.length, 1, `erwartet genau eine Abweichung: ${treffer.map((abweichung) => abweichung.zeile)}`);
    assert.equal(istBlockierend(befund), true);
  });

  it("K11: Fokus live ausgeschaltet meldet eine blockierende Abweichung mit Feldnamen", () => {
    const live = liveAgent(liveSchutzregeln());
    setzeAnPfad(live, FOKUS, false);
    const { befund, treffer } = abweichungenAnSchutzregeln(live);
    const abweichung = abweichungAn(treffer, FOKUS);
    assert.ok(abweichung, `erwartet: Abweichung an ${FOKUS}`);
    assert.ok(abweichung.zeile.includes(abweichung.feld), abweichung.zeile);
    assert.equal(treffer.length, 1, `erwartet genau eine Abweichung: ${treffer.map((abweichung) => abweichung.zeile)}`);
    assert.equal(istBlockierend(befund), true);
  });

  it("K11: fehlen die Schutzregeln live ganz, meldet der Lauf alle neun Felder und blockiert", () => {
    const { befund, treffer } = abweichungenAnSchutzregeln(liveAgent(undefined));
    for (const pfad of SOLL_WERTE.keys()) {
      assert.ok(abweichungAn(treffer, pfad), `erwartet: Abweichung an ${pfad}, wenn guardrails live fehlt`);
    }
    assert.equal(istBlockierend(befund), true);
  });

  it("K11: abweichende Schwelle, Ausführungsart und Auslöse-Aktion erzeugen keine Abweichung", () => {
    const live = liveAgent(
      liveSchutzregeln({ schwelle: ANDERE_SCHWELLE, ausfuehrung: "blocking", aktion: "warn" }),
    );
    const { treffer } = abweichungenAnSchutzregeln(live);
    assert.deepEqual(treffer.map((abweichung) => abweichung.zeile), []);
  });
});
