import { test } from "node:test";
import assert from "node:assert/strict";
import { starteHermesAufPglite, starteHermesAufPgliteBisAbbruch } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

async function startOhneAbbruch(env, erwartung) {
  try {
    return await starteHermesAufPglite({ env });
  } catch (fehler) {
    return assert.fail(`${erwartung}: ${fehler.message}`);
  }
}

test("T-P2-06: MAX_BUDGET_EUR=acht ist keine Einstellung mehr -> Start bricht nicht ab, /healthz 200", async () => {
  const srv = await startOhneAbbruch(
    { MAX_BUDGET_EUR: "acht" },
    "MAX_BUDGET_EUR ist keine Einstellung mehr, der Start darf daran nicht abbrechen",
  );
  try {
    assert.equal((await abrufMitFrist(`${srv.localUrl}/healthz`)).status, 200);
    assert.doesNotMatch(srv.stdout, /MAX_BUDGET_EUR/, "der Start liest die entfallene Kostendecke MAX_BUDGET_EUR nicht mehr");
  } finally {
    await srv.stop();
  }
});

test("Boot-Guard: keine aktive Nummer im Store -> Boot verweigert (exit 1), nennt CLI", async () => {
  const { code, output } = await starteHermesAufPgliteBisAbbruch({ ownerNumber: null });
  assert.equal(code, 1, `erwartet exit 1, Output:\n${output}`);
  assert.match(output, /Keine aktive Nummer im Store/);
  assert.match(output, /bootstrap-tenant/, "verweist actionable aufs Bootstrap-CLI");
  assert.doesNotMatch(output, /Gateway laeuft/, "darf NICHT gestartet sein");
});

test("T-P2-08: vollstaendige Config bootet -> GET /healthz 200 (kein Fehl-Refusal)", async () => {
  const srv = await starteHermesAufPglite({});
  try {
    const res = await abrufMitFrist(`${srv.localUrl}/healthz`);
    assert.equal(res.status, 200, "saubere Config muss unveraendert booten");
  } finally {
    await srv.stop();
  }
});

test("OUT-05 F2: FAKE_ORIGINATE=true ohne SKIP_TWILIO_SIGNATURE_CHECK -> Boot verweigert (exit 1)", async () => {
  const { code, output } = await starteHermesAufPgliteBisAbbruch({
    env: { FAKE_ORIGINATE: "true", SKIP_TWILIO_SIGNATURE_CHECK: "false" },
  });
  assert.equal(code, 1, `erwartet exit 1, Output:\n${output}`);
  assert.match(output, /FAKE_ORIGINATE/);
  assert.doesNotMatch(output, /Gateway laeuft/, "darf NICHT gestartet sein");
});

test("OUT-05-EL: FAKE_ORIGINATE_ELEVENLABS=true ist kein Schalter mehr -> Boot startet ohne Abbruch wegen dieses Schluessels", async () => {
  const srv = await starteHermesAufPglite({
    env: { FAKE_ORIGINATE_ELEVENLABS: "true", SKIP_TWILIO_SIGNATURE_CHECK: "false" },
  });
  try {
    const res = await abrufMitFrist(`${srv.localUrl}/healthz`);
    assert.equal(res.status, 200);
    assert.doesNotMatch(srv.stdout, /FAKE_ORIGINATE_ELEVENLABS/);
    assert.doesNotMatch(srv.stdout, /Start abgebrochen/);
  } finally {
    await srv.stop();
  }
});

test("Boot: FAKE_ORIGINATE=true ohne SKIP_TWILIO_SIGNATURE_CHECK nennt die Bedingung in der Meldung", async () => {
  const { code, output } = await starteHermesAufPgliteBisAbbruch({
    env: { FAKE_ORIGINATE: "true", SKIP_TWILIO_SIGNATURE_CHECK: "false" },
  });
  assert.equal(code, 1, `erwartet exit 1, Output:\n${output}`);
  assert.match(output, /FAKE_ORIGINATE=true ist nur mit SKIP_TWILIO_SIGNATURE_CHECK=true zulaessig/);
});

test("T-P3-11: BASE_ENV bootet gruen, ohne Konfig-Warnung zur Kostendecke und ohne Decke in der Kopfzeile", async () => {
  const srv = await starteHermesAufPglite({});
  try {
    const res = await abrufMitFrist(`${srv.localUrl}/healthz`);
    assert.equal(res.status, 200);
    assert.doesNotMatch(srv.stdout, /Start abgebrochen/);
    assert.doesNotMatch(
      srv.stdout,
      /DEFAULT_TENANT_BUDGET_CENTS/,
      "der Start prueft keine Kostendecke mehr und warnt nicht ueber DEFAULT_TENANT_BUDGET_CENTS",
    );
    assert.doesNotMatch(
      srv.stdout,
      /Budget-Achse|Kosten-Decken|Plattform-Warnschwelle/,
      "die Kopfzeile beim Start nennt keine Decke und keine Achse der Decke",
    );
    assert.doesNotMatch(
      srv.stdout,
      /ohne Preis in modelPricesUsd/,
      "BASE_ENV pinnt claude-haiku-4-5 + claude-sonnet-5, beide bepreist",
    );
  } finally {
    await srv.stop();
  }
});

test("T-P3-12: DEFAULT_TENANT_BUDGET_CENTS=500 bei VOICE_TARIFF_DEFAULT_CENTS=300 bricht den Start nicht mehr ab", async () => {
  const srv = await startOhneAbbruch(
    { DEFAULT_TENANT_BUDGET_CENTS: "500", VOICE_TARIFF_DEFAULT_CENTS: "300" },
    "der Start prueft keine Kostendecke mehr und darf an DEFAULT_TENANT_BUDGET_CENTS nicht abbrechen",
  );
  try {
    assert.equal((await abrufMitFrist(`${srv.localUrl}/healthz`)).status, 200);
    assert.doesNotMatch(srv.stdout, /Start abgebrochen/);
  } finally {
    await srv.stop();
  }
});

test("Warnschwelle entfaellt: PLATFORM_SPEND_WARN_PERCENT=80 ohne Alarmkanal bricht den Start nicht ab", async () => {
  const srv = await startOhneAbbruch(
    { PLATFORM_SPEND_WARN_PERCENT: "80", PLATFORM_ALERT_SMS_TO: "", OUTAGE_ALERT_WINDOW_MS: "0" },
    "die Warnschwelle der Plattform-Ausgaben entfaellt, der Start darf an ihr nicht abbrechen",
  );
  try {
    assert.equal((await abrufMitFrist(`${srv.localUrl}/healthz`)).status, 200);
    assert.doesNotMatch(srv.stdout, /PLATFORM_SPEND_WARN_PERCENT/, "der Start prueft keine Warnschwelle der Plattform-Ausgaben mehr");
  } finally {
    await srv.stop();
  }
});

const UNPRICED_MODEL = "modell-ohne-preis";

test("B4A-BOOT-1: CLAUDE_MODEL ohne Preisstaffel -> Boot bricht ab (exit 1), nennt die ID", async () => {
  const { code, output } = await starteHermesAufPgliteBisAbbruch({ env: { CLAUDE_MODEL: UNPRICED_MODEL } });
  assert.equal(code, 1, `erwartet exit 1, Output:\n${output}`);
  assert.match(output, new RegExp(`\\[boot\\] Start abgebrochen: Modell\\(e\\) ohne Preis in modelPricesUsd: ${UNPRICED_MODEL}`));
  assert.doesNotMatch(output, /Gateway laeuft/, "kein offener Port");
});

test("B4A-BOOT-2: PRECALL_BRIEFING_MODEL ohne Preisstaffel bricht ab - AUCH bei abgeschaltetem Briefing", async () => {
  const { code, output } = await starteHermesAufPgliteBisAbbruch({
    env: { PRECALL_BRIEFING_MODEL: "briefing-ohne-preis", PRECALL_BRIEFING_ENABLED: "false" },
  });
  assert.equal(code, 1, `erwartet exit 1, Output:\n${output}`);
  assert.match(output, /briefing-ohne-preis/);
  assert.doesNotMatch(output, /Gateway laeuft/, "kein offener Port");
});

test("B4A-BOOT-3: eine DATIERTE Snapshot-ID ist ein anderer Schluessel -> Boot bricht ab", async () => {
  const { code, output } = await starteHermesAufPgliteBisAbbruch({
    env: { CLAUDE_MODEL: "claude-haiku-4-5-20251001" },
  });
  assert.equal(code, 1, `erwartet exit 1, Output:\n${output}`);
  assert.match(output, /claude-haiku-4-5-20251001/);
});

test("B4A-BOOT-5: die ausgelieferte Konfiguration startet und nennt im Banner ihre Preisstaffeln", async () => {
  const srv = await starteHermesAufPglite({});
  try {
    assert.equal((await abrufMitFrist(`${srv.localUrl}/healthz`)).status, 200);
    assert.match(
      srv.stdout,
      /^ {2}Preisstaffeln: claude-haiku-4-5 ab \d{4}-\d{2}-\d{2} \(naechste: .+\) \| claude-sonnet-5 ab \d{4}-\d{2}-\d{2}/m,
      "welche Staffel dieser PROZESS faehrt, muss am Log ablesbar sein",
    );
  } finally {
    await srv.stop();
  }
});

const { outboundCallsSeed } = await import("../helpers.js");

const UNZUORDENBARER_KOSTEN_TYP = "inference";
const CALLS_GESAMT = 5;
const CALLS_BEWIESEN = 1;

test("[NIE1] fataler Befund der Kurs- oder STT-Pruefung: Exit 1 und Abbruchzeile mit der Befund-Meldung", async () => {
  const faelle = [
    {
      env: { PROVIDER_TO_BUCKET_RATE_MICRO: "920" },
      abbruchzeile: /^\[boot\] Start abgebrochen: PROVIDER_TO_BUCKET_RATE_MICRO=920 liegt ausserhalb/m,
    },
    {
      env: { STT_PROFILE: "nova3" },
      abbruchzeile: /^\[boot\] Start abgebrochen: STT_PROFILE='nova3' ist unbekannt/m,
    },
  ];
  for (const { env, abbruchzeile } of faelle) {
    const { code, output } = await starteHermesAufPgliteBisAbbruch({ env });
    assert.equal(code, 1, `erwartet exit 1, Output:\n${output}`);
    assert.match(output, abbruchzeile);
    assert.doesNotMatch(output, /Gateway laeuft/);
  }
});

test("[NIE2] Start ohne fatalen Befund: keine Konfig-Warnung aus Kurs- oder STT-Pruefung", async () => {
  const srv = await starteHermesAufPglite({
    env: { PROVIDER_TO_BUCKET_RATE_MICRO: "920000", STT_PROFILE: "accurate" },
  });
  try {
    assert.equal((await abrufMitFrist(`${srv.localUrl}/healthz`)).status, 200);
    const warnzeilen = srv.stdout.split("\n").filter((zeile) => /\[boot\] Konfig-Warnung/.test(zeile));
    for (const zeile of warnzeilen) {
      assert.doesNotMatch(zeile, /PROVIDER_TO_BUCKET_RATE_MICRO|STT_PROFILE/);
    }
    assert.doesNotMatch(srv.stdout, /Start abgebrochen/);
  } finally {
    await srv.stop();
  }
});

test("[NIE3] fataler Befund neben nicht fatalem: vor dem Abbruch keine Konfig-Warnung aus derselben Befundliste", async () => {
  const { code, output } = await starteHermesAufPgliteBisAbbruch({
    env: { COST_TRUING_REQUIRED_RECORD_TYPES: `sip-trunking,${UNZUORDENBARER_KOSTEN_TYP}` },
    seed: outboundCallsSeed(CALLS_GESAMT, CALLS_BEWIESEN, "call_nie3_"),
  });
  assert.equal(code, 1, `erwartet exit 1, Output:\n${output}`);
  assert.match(output, /^\[boot\] Start abgebrochen: COST_TRUING_REQUIRED_RECORD_TYPES fordert/m);
  assert.doesNotMatch(output, /Konfig-Warnung: .*Deckungsquote/);
});
