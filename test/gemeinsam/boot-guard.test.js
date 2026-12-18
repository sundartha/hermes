import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import {
  guardedBoot,
  fakeOriginateBootBlocked,
  alertChannelFindings,
  bootstrapHealDecision,
  sttProfileFindings,
  stalePriceFindings,
  voiceTariffFloorFindings,
  providerRateOutOfBand,
  costTruingBookingFindings,
  elInboundAccessFindings,
  angekuendigterOriginFindings,
  mailerKonstruierbar,
  ALERT_CHANNEL_FINDING,
  BOOTSTRAP_HEAL,
} from "../../src/boot-guard.ts";
import { createPortalRunner } from "../../src/portal-pool.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { fehlerausgabeVonAsync } from "../gemeinsam/fehlerausgabe.js";

const superuserPool = () => ({
  connect: async () => ({
    query: async () => ({ rows: [{ is_su: "on", rolbypassrls: false }] }),
    release() {},
  }),
  end: async () => {},
});

test("T-P0-05a: guardedBoot faengt Portal-Fault, loggt [boot] deaktiviert, returnt false", async () => {
  let result;
  const zeilen = await fehlerausgabeVonAsync(async () => {
    result = await guardedBoot("Web-Login/Portal", () =>
      createPortalRunner({ pool: superuserPool() }),
    );
  });
  const out = zeilen.join("\n");
  assert.equal(result, false);
  assert.match(out, /\[boot\] Web-Login\/Portal deaktiviert/);
});

test("T-P0-05b: guardedBoot returnt true wenn der Block durchlaeuft", async () => {
  let logged = "";
  const orig = console.error;
  console.error = (...a) => {
    logged += a.map(String).join(" ");
  };
  let result;
  try {
    result = await guardedBoot("Web-Login/Portal", async () => {
    });
  } finally {
    console.error = orig;
  }
  assert.equal(result, true);
  assert.ok(!/deaktiviert/.test(logged));
});

test("T-P0-05: Portal-Fault -> /healthz 200, /auth/login 404, Server lebt", async () => {
  const app = express();
  app.get("/healthz", (_q, res) => res.json({ ok: true }));

  const mounted = await guardedBoot("Web-Login/Portal", async () => {
    await createPortalRunner({ pool: superuserPool() });
    app.get("/auth/login", (_q, res) => res.send("login"));
  });
  assert.equal(mounted, false);

  const srv = app.listen(0);
  try {
    await new Promise((r) => srv.once("listening", r));
    const port = srv.address().port;
    const health = await abrufMitFrist(`http://127.0.0.1:${port}/healthz`);
    assert.equal(health.status, 200);
    assert.deepEqual(await health.json(), { ok: true });
    const login = await abrufMitFrist(`http://127.0.0.1:${port}/auth/login`);
    assert.equal(login.status, 404, "Web-Login darf nicht gemountet sein");
  } finally {
    srv.close();
  }
});

test("OUT-05 F2: fakeOriginateBootBlocked-Wahrheitstabelle", () => {
  assert.equal(fakeOriginateBootBlocked({ fakeOriginate: true, skipTwilioSignatureCheck: false }), true);
  assert.equal(fakeOriginateBootBlocked({ fakeOriginate: true, skipTwilioSignatureCheck: true }), false);
  assert.equal(fakeOriginateBootBlocked({ fakeOriginate: false, skipTwilioSignatureCheck: false }), false);
  assert.equal(fakeOriginateBootBlocked({ fakeOriginate: false, skipTwilioSignatureCheck: true }), false);
});

test("P5-B1: alertChannelFindings('') -> genau ein Befund, UNSET, nicht fatal", () => {
  const findings = alertChannelFindings({ platformAlertSmsTo: "" });
  assert.equal(findings.length, 1);
  assert.equal(findings[0].code, ALERT_CHANNEL_FINDING.UNSET);
  assert.equal(findings[0].fatal, false);
});

test("P5-B2: alertChannelFindings(nummer) -> [] (Kanal besetzt, kein Befund)", () => {
  assert.deepEqual(alertChannelFindings({ platformAlertSmsTo: "+491234567890" }), []);
});

test("Alarmkanal-Wahrheitstabelle (GAP-07): leerer Kanal mit einer Warnschwelle aus alter Konfiguration bleibt eine Warnung, nie fatal", () => {
  const findings = alertChannelFindings({
    platformAlertSmsTo: "",
    platformSpendWarnPercent: 80,
  });
  assert.deepEqual(
    findings.map(({ code, fatal }) => ({ code, fatal })),
    [{ code: ALERT_CHANNEL_FINDING.UNSET, fatal: false }],
    "die Warnschwelle der Plattform-Ausgaben entfaellt, ein leerer Kanal sperrt den Start nicht",
  );
});

const FRESH_STORE = Object.freeze({
  activeNumberPresent: false,
  numberCount: 0,
  foreignTenantCount: 0,
  callCount: 0,
  e164: "+15005550006",
  provider: "telnyx",
});

test("Boot-Heilung (GAP-38): aktive Nummer vorhanden -> NOT_NEEDED (Parameter egal)", () => {
  assert.equal(
    bootstrapHealDecision({ ...FRESH_STORE, activeNumberPresent: true }),
    BOOTSTRAP_HEAL.NOT_NEEDED,
  );
  assert.equal(
    bootstrapHealDecision({ ...FRESH_STORE, activeNumberPresent: true, e164: "", provider: "" }),
    BOOTSTRAP_HEAL.NOT_NEEDED,
  );
});

test("Boot-Heilung (GAP-38): jede Spur eines gelebten Stores -> BLOCKED_STORE_NOT_FRESH", () => {
  for (const spur of [{ numberCount: 1 }, { foreignTenantCount: 1 }, { callCount: 1 }]) {
    assert.equal(
      bootstrapHealDecision({ ...FRESH_STORE, ...spur }),
      BOOTSTRAP_HEAL.BLOCKED_STORE_NOT_FRESH,
      `${JSON.stringify(spur)} beweist einen gelebten Store - hier wird NIE geheilt`,
    );
  }
});

test("Boot-Heilung (GAP-38): fehlende/unbrauchbare Parameter -> BLOCKED_PARAMS (kein stiller Fehl-Seed)", () => {
  for (const params of [{ e164: "" }, { e164: "hallo" }, { provider: "twillio" }, { provider: "" }]) {
    assert.equal(
      bootstrapHealDecision({ ...FRESH_STORE, ...params }),
      BOOTSTRAP_HEAL.BLOCKED_PARAMS,
      `${JSON.stringify(params)} darf keine Nummer seeden (sonst gruener Boot mit totem Routing)`,
    );
  }
});

test("Boot-Heilung (GAP-38): frischer Store + brauchbare Parameter -> HEAL", () => {
  assert.equal(bootstrapHealDecision(FRESH_STORE), BOOTSTRAP_HEAL.HEAL);
});

async function logzeileZuWurf(wurf) {
  let ergebnis;
  const zeilen = await fehlerausgabeVonAsync(async () => {
    ergebnis = await guardedBoot("Block", () => {
      throw wurf;
    });
  });
  assert.equal(ergebnis, false);
  return zeilen;
}

test("guardedBoot: ein Error landet mit seiner Meldung in der Logzeile", async () => {
  assert.deepEqual(await logzeileZuWurf(new Error("Pool kaputt")), [
    "[boot] Block deaktiviert (Portal-Pool-Fehler): Pool kaputt",
  ]);
});

test("guardedBoot: ein Text als Wurf landet unveraendert in der Logzeile", async () => {
  assert.deepEqual(await logzeileZuWurf("nur Text"), ["[boot] Block deaktiviert (Portal-Pool-Fehler): nur Text"]);
});

test("guardedBoot: ein Wurf ohne Wert landet als null in der Logzeile", async () => {
  assert.deepEqual(await logzeileZuWurf(null), ["[boot] Block deaktiviert (Portal-Pool-Fehler): null"]);
});

test("guardedBoot: ein Objekt mit message, das kein Error ist, landet als Objekttext in der Logzeile", async () => {
  assert.deepEqual(await logzeileZuWurf({ message: "aus Objekt" }), [
    "[boot] Block deaktiviert (Portal-Pool-Fehler): [object Object]",
  ]);
});

const ohneKanal = { platformAlertSmsTo: "", betterstackAlertUrl: "", platformAlertMailTo: "", mailerVorhanden: false };

test("alertChannelFindings: ohne Fenster-Angabe gilt das Ausfall-Fenster als aus, nur die Warnung fehlt", () => {
  assert.deepEqual(
    alertChannelFindings(ohneKanal).map(({ code, fatal }) => ({ code, fatal })),
    [{ code: ALERT_CHANNEL_FINDING.UNSET, fatal: false }],
  );
});

test("alertChannelFindings: mit Fenster ueber null und ohne Kanal ist der Start fatal", () => {
  assert.deepEqual(
    alertChannelFindings({ ...ohneKanal, outageAlertWindowMs: 1 }).map(({ code, fatal }) => ({ code, fatal })),
    [{ code: ALERT_CHANNEL_FINDING.BOTH_UNSET_WITH_OUTBOUND, fatal: true }],
  );
});

const meldungen = (befunde) => befunde.map(({ message }) => message);

test("Meldungstext: unbekanntes STT-Profil nennt den Wert", () => {
  assert.deepEqual(meldungen(sttProfileFindings("zzz")), ["STT_PROFILE='zzz' ist unbekannt. Gueltig: accurate."]);
});

test("Meldungstext: veraltete Preisstaffel nennt die 90 Tage", () => {
  assert.deepEqual(
    meldungen(stalePriceFindings({ m1: { asOf: "2026-01-01", source: "src-x" } }, "2026-11-01")),
    ["Preisstaffel 'm1' wurde am 2026-01-01 abgerufen (aelter als 90 Tage) - Raten gegen src-x pruefen."],
  );
});

test("Meldungstext: Tarif unter der Vollkostenschwelle nennt Tarif, Schwelle und Deckung", () => {
  assert.deepEqual(
    meldungen(voiceTariffFloorFindings({ domesticTariffCents: 20, fullCostFloorCents: 30, coveragePercent: 55, minCoveragePercent: 80 })),
    ["VOICE_TARIFF_DOMESTIC_CENTS=20 liegt unter der Vollkostenschwelle VOICE_TARIFF_FULL_COST_FLOOR_CENTS=30 (Abgleich-Deckung 55%, COST_TRUING_MIN_COVERAGE_PERCENT=80% - Kontext, seit KV2-10 kein Ausloeser mehr) - der gesenkte Tarif ist der Buchungswert jedes nicht abgeglichenen Calls und wird von der Messung nicht gedeckt."],
  );
});

test("Meldungstext: Anbieterkurs ausserhalb des Bandes nennt Band und Anker", () => {
  assert.deepEqual(
    meldungen(providerRateOutOfBand(5)),
    ["PROVIDER_TO_BUCKET_RATE_MICRO=5 liegt ausserhalb des Toleranzbandes 460000..1840000 (Anker 920000 = 0,92 je Einheit). Haeufigste Ursache: Zehnerpotenz-Vertipper (920 statt 920000). Der Kurs bewegt seit der Korrekturbuchung Geld - der Start wird verweigert."],
  );
});

test("Meldungstext: Beleg-Buchung nennt Belegtypen und Deckungsquote", () => {
  assert.deepEqual(
    meldungen(costTruingBookingFindings({ requiredRecordTypes: ["x"], assignableRecordTypes: ["y"], coveragePercent: 55, minCoveragePercent: 80 })),
    [
      "COST_TRUING_REQUIRED_RECORD_TYPES fordert x - kein zuordenbarer Belegtyp. Zuordenbar sind exakt: y.",
      "Deckungsquote 55% liegt unter COST_TRUING_MIN_COVERAGE_PERCENT=80% - Korrekturbuchungen laufen auf einer duennen Datenlage.",
    ],
  );
});

test("Meldungstext: unvollstaendiger EL-Inbound-Zugang nennt jeden Mangel", () => {
  assert.deepEqual(
    meldungen(elInboundAccessFindings({ sipUser: "", sipPassword: "", initWebhookToken: "" })),
    ["Der Zugang des EL-Inbound-Wegs ist unvollstaendig: ELEVENLABS_INBOUND_SIP_USER fehlt, ELEVENLABS_INBOUND_SIP_PASSWORD fehlt, ELEVENLABS_INIT_WEBHOOK_TOKEN fehlt. Handlung: die Geheimnisse per Skript-Lauf neu setzen."],
  );
});

test("Meldungstext: unparsbarer Allowlist-Eintrag nennt die Position", () => {
  assert.deepEqual(
    meldungen(angekuendigterOriginFindings({ publicUrl: "https://a.b", allowedOrigins: ["https://ok.de", "nix"] })),
    ["MCP_ALLOWED_ORIGINS: Eintrag 2 ist kein absoluter http(s)-Origin (erwartet z.B. https://chatgpt.com, ohne Pfad). Der Wert wird bewusst nicht geloggt."],
  );
});

test("mailerKonstruierbar: ein gesetzter Wert genuegt, beide leer nicht", () => {
  assert.equal(mailerKonstruierbar({ brevoApiKey: "", smtpHost: "h" }), true);
  assert.equal(mailerKonstruierbar({ brevoApiKey: "k", smtpHost: "" }), true);
  assert.equal(mailerKonstruierbar({ brevoApiKey: "", smtpHost: "" }), false);
});
