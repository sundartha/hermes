import { test } from "node:test";
import assert from "node:assert/strict";
import {
  guardedBoot,
  fakeOriginateBootBlocked,
  alertChannelFindings,
  bootstrapHealDecision,
  sttProfileFindings,
  stalePriceFindings,
  providerRateOutOfBand,
  elInboundAccessFindings,
  angekuendigterOriginFindings,
  mailerKonstruierbar,
  ALERT_CHANNEL_FINDING,
  BOOTSTRAP_HEAL,
} from "../../src/konfiguration/boot-guard.ts";
import { createPortalRunner } from "../../src/kundenkonto/eingang.ts";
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

test("Nachgestellte Anrufe verhindern den Start genau dann, wenn die Signaturprüfung an ist", () => {
  assert.equal(fakeOriginateBootBlocked({ fakeOriginate: true, skipTwilioSignatureCheck: false }), true);
  assert.equal(fakeOriginateBootBlocked({ fakeOriginate: true, skipTwilioSignatureCheck: true }), false);
  assert.equal(fakeOriginateBootBlocked({ fakeOriginate: false, skipTwilioSignatureCheck: false }), false);
  assert.equal(fakeOriginateBootBlocked({ fakeOriginate: false, skipTwilioSignatureCheck: true }), false);
});

test("P5-B2: alertChannelFindings(nummer) -> [] (Kanal besetzt, kein Befund)", () => {
  assert.deepEqual(alertChannelFindings({ platformAlertSmsTo: "+491234567890" }), []);
});

const FRESH_STORE = Object.freeze({
  activeNumberPresent: false,
  numberPresent: false,
  foreignTenantPresent: false,
  callPresent: false,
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
  for (const spur of [{ numberPresent: true }, { foreignTenantPresent: true }, { callPresent: true }]) {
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

test("Meldungstext: Anbieterkurs ausserhalb des Bandes nennt Band und Anker", () => {
  assert.deepEqual(
    meldungen(providerRateOutOfBand(5)),
    ["PROVIDER_TO_BUCKET_RATE_MICRO=5 liegt ausserhalb des Toleranzbandes 460000..1840000 (Anker 920000 = 0,92 je Einheit). Haeufigste Ursache: Zehnerpotenz-Vertipper (920 statt 920000). Der Kurs bewegt seit der Korrekturbuchung Geld - der Start wird verweigert."],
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
