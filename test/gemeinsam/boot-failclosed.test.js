import { test } from "node:test";
import assert from "node:assert/strict";
import { sttProfileFindings } from "../../src/konfiguration/boot-guard.ts";
import { starteHermesAufTestdatenbank, starteHermesAufTestdatenbankBisAbbruch } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const STARTABBRUECHE = [
  {
    grund: "FAKE_ORIGINATE=true ohne SKIP_TWILIO_SIGNATURE_CHECK=true",
    optionen: { env: { FAKE_ORIGINATE: "true", SKIP_TWILIO_SIGNATURE_CHECK: "false" } },
    nennt: ["FAKE_ORIGINATE", "SKIP_TWILIO_SIGNATURE_CHECK"],
  },
  {
    grund: "Modelle für Zusammenfassung und Vorbereitung ohne Preis, auch bei abgeschalteter Vorbereitung",
    optionen: {
      env: {
        LLM_MODEL: "modell-ohne-preis",
        PRECALL_BRIEFING_MODEL: "briefing-ohne-preis",
        PRECALL_BRIEFING_ENABLED: "false",
      },
    },
    nennt: ["modell-ohne-preis", "briefing-ohne-preis", "LLM_PRICES"],
  },
];

for (const { grund, optionen, nennt } of STARTABBRUECHE) {
  test(`Startabbruch: ${grund} -> Exit 1, eine Startmeldung nennt die Ursache`, async () => {
    const { code, output } = await starteHermesAufTestdatenbankBisAbbruch(optionen);
    assert.equal(code, 1, `erwartet Exit 1, Ausgabe:\n${output}`);
    const startmeldungen = output.split("\n").filter((zeile) => zeile.startsWith("[boot]"));
    assert.ok(
      startmeldungen.some((zeile) => nennt.every((teil) => zeile.includes(teil))),
      `keine Startmeldung nennt ${nennt.join(" und ")}, Ausgabe:\n${output}`,
    );
  });
}

test("Sprachprofil: nur das bekannte Profil ist ohne Befund, jedes andere verhindert den Start", () => {
  assert.deepEqual(sttProfileFindings("accurate"), []);
  for (const profil of ["nova3", "ACCURATE", "", undefined]) {
    assert.deepEqual(sttProfileFindings(profil).map(({ fatal }) => fatal), [true], `Profil ${profil}`);
  }
});

const ENTFALLENE_VARIABLEN = {
  MAX_BUDGET_EUR: "acht",
  DEFAULT_TENANT_BUDGET_CENTS: "500",
  PLATFORM_SPEND_WARN_PERCENT: "80",
  FAKE_ORIGINATE_ELEVENLABS: "true",
  TTS_CHARACTER_QUOTA: "0",
  TTS_CHARACTER_QUOTA_WARN_PERCENT: "unsinn",
  TTS_QUOTA_CYCLE_ANCHOR_DAY: "99",
};

test("Entfallene Variablen verhindern den Start nicht: Hermes läuft und /healthz antwortet 200", async () => {
  const srv = await starteHermesAufTestdatenbank({
    env: {
      ...ENTFALLENE_VARIABLEN,
      SKIP_TWILIO_SIGNATURE_CHECK: "false",
      VOICE_TARIFF_DEFAULT_CENTS: "300",
      PLATFORM_ALERT_SMS_TO: "",
      OUTAGE_ALERT_WINDOW_MS: "0",
    },
  });
  try {
    assert.equal((await abrufMitFrist(`${srv.localUrl}/healthz`)).status, 200);
  } finally {
    await srv.stop();
  }
});
