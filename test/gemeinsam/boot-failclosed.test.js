import { test } from "node:test";
import assert from "node:assert/strict";
import { config } from "../../src/config.ts";
import { sttProfileFindings, unpricedModels } from "../../src/konfiguration/boot-guard.ts";
import { starteHermesAufTestdatenbank, starteHermesAufTestdatenbankBisAbbruch } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const STARTABBRUECHE = [
  {
    grund: "keine aktive Nummer im Speicher",
    optionen: { ownerNumber: null },
    nennt: ["bootstrap-tenant"],
  },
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
  {
    grund: "Anbieterkurs außerhalb der Spanne",
    optionen: { env: { PROVIDER_TO_BUCKET_RATE_MICRO: "920" } },
    nennt: ["PROVIDER_TO_BUCKET_RATE_MICRO", "920"],
  },
  {
    grund: "unbekanntes Sprachprofil",
    optionen: { env: { STT_PROFILE: "nova3" } },
    nennt: ["STT_PROFILE", "nova3"],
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

const MODELLE = [
  ["claude-haiku-4-5", true],
  ["claude-haiku-5-5", true],
  ["claude-sonnet-5", true],
  ["claude-haiku-4-5-20251001", false],
];

for (const [modell, hatPreis] of MODELLE) {
  test(`Modellpreis: ${modell} hat in der ausgelieferten Preisliste ${hatPreis ? "einen" : "keinen"} Preis`, () => {
    assert.deepEqual(unpricedModels([modell], config.llm.modelPricesUsd), hatPreis ? [] : [modell]);
  });
}

test("Sprachprofil: nur das bekannte Profil ist ohne Befund, jedes andere verhindert den Start", () => {
  assert.deepEqual(sttProfileFindings("accurate"), []);
  for (const profil of ["nova3", "ACCURATE", "", undefined]) {
    assert.deepEqual(sttProfileFindings(profil).map(({ fatal }) => fatal), [true], `Profil ${profil}`);
  }
});

test("Start mit gültiger Konfiguration: /healthz 200, das Log nennt die Preisstaffel jedes Modells", async () => {
  const srv = await starteHermesAufTestdatenbank({});
  try {
    assert.equal((await abrufMitFrist(`${srv.localUrl}/healthz`)).status, 200);
    for (const modell of ["claude-haiku-4-5", "claude-sonnet-5"]) {
      assert.match(srv.stdout, new RegExp(`${modell} ab \\d{4}-\\d{2}-\\d{2}`));
    }
    const warnungen = srv.stdout.split("\n").filter((zeile) => zeile.startsWith("[boot] Konfig-Warnung"));
    for (const variable of ["PROVIDER_TO_BUCKET_RATE_MICRO", "STT_PROFILE"]) {
      assert.deepEqual(warnungen.filter((zeile) => zeile.includes(variable)), []);
    }
  } finally {
    await srv.stop();
  }
});

const ENTFALLENE_VARIABLEN = {
  MAX_BUDGET_EUR: "acht",
  DEFAULT_TENANT_BUDGET_CENTS: "500",
  PLATFORM_SPEND_WARN_PERCENT: "80",
  FAKE_ORIGINATE_ELEVENLABS: "true",
};

test("Entfallene Variablen verhindern den Start nicht und kommen im Log nicht vor", async () => {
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
    for (const variable of Object.keys(ENTFALLENE_VARIABLEN)) {
      assert.equal(srv.stdout.includes(variable), false, `das Log nennt ${variable}`);
    }
  } finally {
    await srv.stop();
  }
});
