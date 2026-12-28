import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { config, assertConfig, productionAuthHints, productionFootguns } from "../../src/config.ts";
import { makeConfigOverrides, CONFIG_REQUIRED_OK, STRIPE_KONFIGURATION_OK } from "../helpers.js";
import { mitPflichtwertenInDerUmgebung } from "../helpers/pflicht-umgebung.js";
import { LLM_SCHLUESSEL_BEISPIEL, STRIPE_START_LIVE_SCHLUESSEL } from "./erfundene-geheimnisse.js";
import { fehlerausgabeVon } from "./fehlerausgabe.js";
import { OPENAI_KOMPATIBEL } from "./openai-anbieter.js";
import { pgSpeicherKonfiguration } from "./pg-start-umgebung.js";
import { startpruefungMit } from "./startpruefung-mit.js";

const withConfigOverrides = mitPflichtwertenInDerUmgebung(makeConfigOverrides(config).withConfigOverrides);
const AUF_POSTGRES = Object.freeze(pgSpeicherKonfiguration("postgres://x"));

const REQUIRED_OK = {
  ...CONFIG_REQUIRED_OK,
  platformAlertSmsTo: "+15005550006",
};

test("assertConfig: ohne STRIPE_WEBHOOK_SECRET ist fail-closed (W4)", () => {
  withConfigOverrides({ ...REQUIRED_OK, stripeWebhookSecret: "" }, () => {
    assert.equal(assertConfig(), false, "ohne STRIPE_WEBHOOK_SECRET kein Start");
  });
});

const SICHERE_ANMELDUNG = Object.freeze({
  dashboardPassword: "geheim",
  mcpAuth: "",
  oauthIssuerUrl: "",
  oauthAudience: "",
});
const SAFE_PROD = {
  server: { publicUrl: "https://agent.test", publicUrlExplicit: true },
  safety: { skipTwilioSignatureCheck: false },
  auth: SICHERE_ANMELDUNG,
};

test("T-P0-5-01: nicht-Produktion -> nie Footguns (alle Schalter offen erlaubt)", () => {
  const wideOpen = {
    auth: { dashboardPassword: "", mcpAuth: "off", oauthIssuerUrl: "http://evil.example" },
    safety: { skipTwilioSignatureCheck: true },
  };
  assert.deepEqual(productionFootguns(wideOpen, false), [], "lokal/Test bleibt alles erlaubt");
});

test("T-P0-5-02: Produktion + alles entschaerft -> keine Footguns", () => {
  assert.deepEqual(productionFootguns(SAFE_PROD, true), [], "saubere Hosting-Config hat keine Footguns");
});

test("T-P0-5-03: Produktion + fehlendes DASHBOARD_PASSWORD -> fatal (nennt Var)", () => {
  const errors = productionFootguns({ ...SAFE_PROD, auth: { ...SAFE_PROD.auth, dashboardPassword: "" } }, true);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /DASHBOARD_PASSWORD/);
});

test("T-P0-5-04: Produktion + MCP_AUTH=off -> fatal (nennt Var)", () => {
  const errors = productionFootguns({ ...SAFE_PROD, auth: { ...SAFE_PROD.auth, mcpAuth: "off" } }, true);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /MCP_AUTH=off/);
});

test("T-P0-5-05: Produktion + SKIP_TWILIO_SIGNATURE_CHECK=true -> fatal (nennt Var)", () => {
  const errors = productionFootguns({ ...SAFE_PROD, safety: { ...SAFE_PROD.safety, skipTwilioSignatureCheck: true } }, true);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /SKIP_TWILIO_SIGNATURE_CHECK/);
});

test("T-P0-5-06: Produktion + http-OAUTH_ISSUER_URL -> fatal; https + localhost-http erlaubt", () => {
  assert.match(productionFootguns({ ...SAFE_PROD, auth: { ...SAFE_PROD.auth, oauthIssuerUrl: "http://idp.example" } }, true)[0], /OAUTH_ISSUER_URL/);
  assert.deepEqual(productionFootguns({ ...SAFE_PROD, auth: { ...SAFE_PROD.auth, oauthIssuerUrl: "https://idp.example" } }, true), [], "https-Issuer ist sicher");
  assert.deepEqual(productionFootguns({ ...SAFE_PROD, auth: { ...SAFE_PROD.auth, oauthIssuerUrl: "http://127.0.0.1:8080" } }, true), [], "localhost-IdP bleibt erlaubt");
  assert.deepEqual(productionFootguns({ ...SAFE_PROD, auth: { ...SAFE_PROD.auth, oauthIssuerUrl: "http://localhost:8080/x" } }, true), [], "localhost-IdP bleibt erlaubt");
});

test("T-P0-5-15: Produktion + leeres OAUTH_AUDIENCE -> kein Footgun (kanonischer Default gilt)", () => {
  assert.deepEqual(productionFootguns({ ...SAFE_PROD, auth: { ...SAFE_PROD.auth, oauthAudience: "" } }, true), []);
});

test("T-P0-5-16: Produktion + kanonisches OAUTH_AUDIENCE (auch mit Schraegstrich) -> kein Footgun", () => {
  assert.deepEqual(
    productionFootguns({ ...SAFE_PROD, auth: { ...SAFE_PROD.auth, oauthAudience: "https://agent.test/mcp" } }, true),
    [],
  );
  assert.deepEqual(
    productionFootguns({ ...SAFE_PROD, auth: { ...SAFE_PROD.auth, oauthAudience: "https://agent.test/mcp/" } }, true),
    [],
    "ein live gemeintes trailing-slash-Mcp darf keinen Boot-Abbruch ausloesen (PM-8)",
  );
});

test("T-P0-5-17: Produktion + divergentes OAUTH_AUDIENCE -> fatal (nennt Var)", () => {
  const errors = productionFootguns(
    { ...SAFE_PROD, auth: { ...SAFE_PROD.auth, oauthAudience: "https://fremd.example/mcp" } },
    true,
  );
  assert.equal(errors.length, 1);
  assert.match(errors[0], /OAUTH_AUDIENCE/);
});

test("T-P0-5-07: Produktion + mehrere Footguns -> alle gesammelt", () => {
  const ANZAHL_GLEICHZEITIGER_FOOTGUNS = 5;
  const errors = productionFootguns(
    {
      auth: { dashboardPassword: "", mcpAuth: "off", oauthIssuerUrl: "http://idp.example" },
      safety: { skipTwilioSignatureCheck: true },
      server: { publicUrlExplicit: false },
    },
    true,
  );
  assert.equal(errors.length, ANZAHL_GLEICHZEITIGER_FOOTGUNS, "alle fünf Footguns werden gemeldet, nicht nur der erste");
});

function withProdEnv(fn) {
  const saved = process.env.RENDER_EXTERNAL_URL;
  process.env.RENDER_EXTERNAL_URL = "https://agent.onrender.com";
  try { return fn(); } finally {
    if (saved === undefined) delete process.env.RENDER_EXTERNAL_URL;
    else process.env.RENDER_EXTERNAL_URL = saved;
  }
}

const REQUIRED_OK_PROD = {
  anthropicApiKey: "x",
  publicUrl: "https://agent.onrender.com", publicUrlExplicit: true, ...AUF_POSTGRES, ...STRIPE_KONFIGURATION_OK,
  stripeSecretKey: STRIPE_START_LIVE_SCHLUESSEL,
  mcpAuth: "", skipTwilioSignatureCheck: false, oauthIssuerUrl: "", dashboardPassword: "",
};

test("T-P0-5-08: assertConfig im Hosting -> Footgun macht Boot-Refusal (false) + nennt Var", () => {
  withProdEnv(() => withConfigOverrides(REQUIRED_OK_PROD, () => {
    const lines = fehlerausgabeVon(() => {
      assert.equal(assertConfig(), false, "fehlendes DASHBOARD_PASSWORD im Hosting -> assertConfig false");
    });
    const out = lines.join("\n");
    assert.match(out, /Boot wird verweigert/);
    assert.match(out, /DASHBOARD_PASSWORD/);
  }));
});

test("T-P0-5-09: assertConfig im Hosting + alles entschaerft -> kein Footgun-Refusal (true)", () => {
  withProdEnv(() => withConfigOverrides({ ...REQUIRED_OK_PROD, dashboardPassword: "geheim", databaseUrl: "postgres://test-db", betterstackAlertUrl: "https://in.logs.betterstack.test/x" }, () => {
    fehlerausgabeVon(() => {
      assert.equal(assertConfig(), true, "saubere Hosting-Config bootet (kein Fehl-Refusal)");
    });
  }));
});

const HOSTING_STARTFAEHIG = {
  RENDER_EXTERNAL_URL: "https://agent.onrender.com",
  PUBLIC_URL: "https://agent.onrender.com",
  DASHBOARD_PASSWORD: "prod-geheim",
  SKIP_TWILIO_SIGNATURE_CHECK: "false",
  STRIPE_SECRET_KEY: STRIPE_START_LIVE_SCHLUESSEL,
  BETTERSTACK_ALERT_URL: "https://in.logs.betterstack.com/x",
};

const SPERRGRUENDE_IM_HOSTING = [
  { umgebung: { MCP_AUTH: "off" }, nennt: ["MCP_AUTH=off"], laden: () => import("../../src/config.ts?sperrgrund-mcp-auth") },
  { umgebung: { SKIP_TWILIO_SIGNATURE_CHECK: "true" }, nennt: ["SKIP_TWILIO_SIGNATURE_CHECK"], laden: () => import("../../src/config.ts?sperrgrund-signatur") },
  { umgebung: { OAUTH_ISSUER_URL: "http://idp.example" }, nennt: ["OAUTH_ISSUER_URL"], laden: () => import("../../src/config.ts?sperrgrund-issuer") },
  { umgebung: { OAUTH_ISSUER_URL: "http://localhost.evil.example" }, nennt: ["OAUTH_ISSUER_URL"], laden: () => import("../../src/config.ts?sperrgrund-issuer-fremder-localhost") },
  { umgebung: { OAUTH_AUDIENCE: "https://fremd.example/mcp" }, nennt: ["OAUTH_AUDIENCE"], laden: () => import("../../src/config.ts?sperrgrund-audience") },
  { umgebung: { PUBLIC_URL: "" }, nennt: ["PUBLIC_URL", "https://<host>"], laden: () => import("../../src/config.ts?sperrgrund-public-url") },
];

for (const { umgebung, nennt, laden } of SPERRGRUENDE_IM_HOSTING) {
  const [[name, wert]] = Object.entries(umgebung);
  test(`Hosting mit ${name}=${wert || "(leer)"} in der Umgebung: kein Start, genau ein Befund nennt die Variable`, async () => {
    const { startet, ausgabe, befunde } = await startpruefungMit({ ...HOSTING_STARTFAEHIG, ...umgebung }, laden);
    assert.equal(startet, false, ausgabe);
    assert.equal(befunde.length, 1, ausgabe);
    for (const teil of nennt) assert.ok(befunde[0].includes(teil), ausgabe);
  });
}

const ISSUER_STARTET_IM_HOSTING = [
  ["http://[::1]:3000", () => import("../../src/config.ts?issuer-ipv6-loopback")],
  ["http://localhost", () => import("../../src/config.ts?issuer-localhost-ohne-port")],
  ["http://localhost/pfad", () => import("../../src/config.ts?issuer-localhost-pfad")],
  ["", () => import("../../src/config.ts?issuer-leer")],
];

for (const [adresse, laden] of ISSUER_STARTET_IM_HOSTING) {
  test(`Hosting mit OAUTH_ISSUER_URL=${adresse || "(leer)"}: Hermes startet`, async () => {
    const { startet, ausgabe } = await startpruefungMit({ ...HOSTING_STARTFAEHIG, OAUTH_ISSUER_URL: adresse }, laden);
    assert.equal(startet, true, ausgabe);
  });
}

test("T2-04-01: Produktion + publicUrlExplicit=false -> genau ein Befund, nennt Var + Sollform, kein Wert-Echo", () => {
  const errors = productionFootguns(
    { ...SAFE_PROD, server: { ...SAFE_PROD.server, publicUrlExplicit: false } },
    true,
  );
  assert.equal(errors.length, 1);
  assert.match(errors[0], /PUBLIC_URL/);
  assert.match(errors[0], /https:\/\/<host>/);
  assert.doesNotMatch(errors[0], /agent\.test/, "kein Echo des konfigurierten Wertes");
});

test("T2-04-02: Produktion + publicUrlExplicit=true -> kein Footgun", () => {
  assert.deepEqual(
    productionFootguns({ ...SAFE_PROD, server: { ...SAFE_PROD.server, publicUrlExplicit: true } }, true),
    [],
  );
});

test("T2-04-03: nicht-Produktion + publicUrlExplicit=false -> kein Footgun (Rueckfall-Quelle ist der Produktionsdiskriminator)", () => {
  assert.deepEqual(
    productionFootguns({ ...SAFE_PROD, server: { ...SAFE_PROD.server, publicUrlExplicit: false } }, false),
    [],
  );
});

const MCP_AUTH_PATTERN = /MCP_AUTH/;

test("T2-03-01: Produktion + mcpAuth=token -> genau eine Zeile, nennt MCP_AUTH", () => {
  const hints = productionAuthHints({ ...SAFE_PROD, auth: { ...SAFE_PROD.auth, mcpAuth: "token" } }, true);
  assert.equal(hints.length, 1);
  assert.match(hints[0], MCP_AUTH_PATTERN);
});

test("T2-03-02: Produktion + mcpAuth='' (leer) -> genau eine Zeile, nennt MCP_AUTH", () => {
  const hints = productionAuthHints({ ...SAFE_PROD, auth: { ...SAFE_PROD.auth, mcpAuth: "" } }, true);
  assert.equal(hints.length, 1);
  assert.match(hints[0], MCP_AUTH_PATTERN);
});

test("T2-03-03: Produktion + mcpAuth Tippfehler ('oath') -> genau eine Zeile", () => {
  const hints = productionAuthHints({ ...SAFE_PROD, auth: { ...SAFE_PROD.auth, mcpAuth: "oath" } }, true);
  assert.equal(hints.length, 1);
});

test("T2-03-04: Produktion + mcpAuth=oauth -> keine Zeile", () => {
  const hints = productionAuthHints({ ...SAFE_PROD, auth: { ...SAFE_PROD.auth, mcpAuth: "oauth" } }, true);
  assert.deepEqual(hints, []);
});

test("T2-03-05: Produktion + mcpAuth=off -> keine Zeile (kein Doppel-Report, bereits fatal)", () => {
  const cfg = { ...SAFE_PROD, auth: { ...SAFE_PROD.auth, mcpAuth: "off" } };
  assert.deepEqual(productionAuthHints(cfg, true), []);
  const fatalErrors = productionFootguns(cfg, true);
  assert.ok(
    fatalErrors.some((zeile) => /MCP_AUTH=off/.test(zeile)),
    "MCP_AUTH=off bleibt ueber productionFootguns fatal sichtbar - kein Signalverlust",
  );
});

test("T2-03-06: nicht-Produktion -> immer keine Zeile, egal welcher mcpAuth-Wert", () => {
  for (const mcpAuth of ["", "token", "off"]) {
    const hints = productionAuthHints({ ...SAFE_PROD, auth: { ...SAFE_PROD.auth, mcpAuth } }, false);
    assert.deepEqual(hints, [], `mcpAuth=${mcpAuth}`);
  }
});

test("T2-03-07: der Hinweistext leakt niemals den Token-Wert (nur den Variablennamen)", () => {
  const marker = "T203-MARKER-xyz";
  const hints = productionAuthHints(
    { ...SAFE_PROD, auth: { ...SAFE_PROD.auth, mcpAuth: "token", mcpAuthToken: marker } },
    true,
  );
  assert.ok(
    hints.every((zeile) => !zeile.includes(marker)),
    "kein Hinweistext darf den Token-Wert enthalten",
  );
});

test("T2-03-08: keine Sperrwirkung an der Wurzel - Token-Modus bleibt in productionFootguns nicht-fatal", () => {
  const cfg = { ...SAFE_PROD, auth: { ...SAFE_PROD.auth, mcpAuth: "token", mcpAuthToken: "x" } };
  assert.deepEqual(productionFootguns(cfg, true), []);
});

const WEB_REQUIRED_OK = {
  anthropicApiKey: "x",
  publicUrl: "https://example.test",
  mcpAuth: "",
  ...AUF_POSTGRES,
  ...STRIPE_KONFIGURATION_OK,
  platformAlertSmsTo: "+15005550006",
};
const WEB_DIST_MSG = "WEB_DIST_DIR-Build";

test("WEB_DIST_DIR gesetzt, aber kein index.html -> assertConfig false + nennt WEB_DIST_DIR", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hermes-webdist-noindex-"));
  try {
    withConfigOverrides({ ...WEB_REQUIRED_OK, webDistDir: dir }, () => {
      const lines = fehlerausgabeVon(() => {
        assert.equal(assertConfig(), false, "fehlendes index.html -> Boot-Refusal");
      });
      assert.ok(
        lines.join("\n").includes(WEB_DIST_MSG),
        "Diagnose muss die WEB_DIST_DIR-Build-Meldung nennen",
      );
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Gegenprobe: WEB_DIST_DIR mit index.html -> assertConfig true, kein WEB_DIST_DIR-Flag", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hermes-webdist-ok-"));
  fs.writeFileSync(path.join(dir, "index.html"), "<!doctype html><title>ok</title>");
  try {
    withConfigOverrides({ ...WEB_REQUIRED_OK, webDistDir: dir }, () => {
      const lines = fehlerausgabeVon(() => {
        assert.equal(assertConfig(), true, "vorhandenes index.html -> Boot ok");
      });
      assert.ok(
        !lines.join("\n").includes(WEB_DIST_MSG),
        "kein WEB_DIST_DIR-Build-Flag wenn index.html existiert",
      );
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

import { configFatalErrors } from "../../src/config.ts";

const BASIS = {
  ...CONFIG_REQUIRED_OK,
  webDistDir: "",
  llmProvider: "anthropic",
  llmBaseUrl: "",
  llmApiKey: "",
  oauthIssuerUrl: "",
  ...AUF_POSTGRES,
  sessionSecret: "",
  selfServiceEnabled: false,
  multiTenant: false,
  provisioningEnabled: false,
  skipTwilioSignatureCheck: false,
  statusToken: "",
  deployToken: "",
  platformAlertSmsTo: "+15005550006",
};

function lauf(ueberschreibung) {
  let ergebnis;
  const zeilen = fehlerausgabeVon(() => {
    withConfigOverrides({ ...BASIS, ...ueberschreibung }, () => {
      ergebnis = assertConfig();
    });
  });
  return { ergebnis, text: zeilen.join("\n") };
}

const PFLICHT_FAELLE = [
  [
    "anthropic mit einem Schluessel nur aus Leerzeichen",
    { anthropicApiKey: "  " },
    "fehlt/ungueltig: ANTHROPIC_API_KEY (weil LLM_PROVIDER=anthropic)",
  ],
  [
    "openai-kompatibel ohne Adresse",
    { llmProvider: "openai-kompatibel", llmApiKey: LLM_SCHLUESSEL_BEISPIEL },
    "fehlt/ungueltig: LLM_BASE_URL (weil LLM_PROVIDER=openai-kompatibel)",
  ],
  [
    "openai-kompatibel ohne Schluessel",
    { llmProvider: "openai-kompatibel", llmBaseUrl: "https://anbieter.test/v1" },
    "fehlt/ungueltig: LLM_API_KEY (weil LLM_PROVIDER=openai-kompatibel)",
  ],
  [
    "openai-kompatibel ohne Modell",
    { ...OPENAI_KOMPATIBEL, llmModel: "" },
    "fehlt/ungueltig: LLM_MODEL (weil LLM_PROVIDER=openai-kompatibel)",
  ],
  ["publicUrl leer", { publicUrl: "" }, "fehlt/ungueltig: PUBLIC_URL"],
  ["publicUrl Platzhalter", { publicUrl: "https://CHANGE-ME.test" }, "fehlt/ungueltig: PUBLIC_URL"],
  [
    "oauth ohne Issuer",
    { mcpAuth: "oauth" },
    "fehlt/ungueltig: OAUTH_ISSUER_URL (weil MCP_AUTH=oauth)",
  ],
  [
    "ohne Datenbank",
    { databaseUrl: "" },
    "fehlt/ungueltig: DATABASE_URL",
  ],
  [
    "ohne Stripe-Schluessel",
    { stripeSecretKey: "" },
    "fehlt/ungueltig: STRIPE_SECRET_KEY",
  ],
];

for (const [name, ueberschreibung, erwartet] of PFLICHT_FAELLE) {
  test(`assertConfig: Pflichtangabe ${name} verweigert den Boot mit Klartext`, () => {
    const { ergebnis, text } = lauf(ueberschreibung);
    assert.equal(ergebnis, false, `der Start wird verweigert: ${erwartet}`);
    assert.ok(text.includes(`  - ${erwartet}\n`) || text.includes(`  - ${erwartet}`), text);
    assert.match(text, /\[Konfiguration fatal\] Boot wird verweigert:/);
    assert.match(text, /\(\.env pruefen; \.env\.example kopieren: cp \.env\.example \.env\)/);
  });
}

test("assertConfig: Vorab-Recherche mit openai-kompatibel verweigert den Boot und sagt, dass sie nur mit anthropic geht", () => {
  const { ergebnis, text } = lauf({ ...OPENAI_KOMPATIBEL, researchEnabled: true });
  assert.equal(ergebnis, false, "RESEARCH_ENABLED=true mit openai-kompatibel darf nicht starten");
  const meldungen = text.split("\n").filter((zeile) => zeile.startsWith("  - "));
  assert.equal(meldungen.length, 1, text);
  assert.match(meldungen[0], /RESEARCH_ENABLED/);
  assert.match(meldungen[0], /LLM_PROVIDER/);
  assert.match(meldungen[0], /nur mit (LLM_PROVIDER=)?anthropic/);
});

test("assertConfig: Vorab-Recherche mit anthropic startet", () => {
  const { ergebnis, text } = lauf({ llmProvider: "anthropic", researchEnabled: true });
  assert.equal(ergebnis, true, text);
});

test("assertConfig: vollstaendige Pflichtangaben liefern true ohne Fatal-Meldung", () => {
  const { ergebnis, text } = lauf({});
  assert.equal(ergebnis, true);
  assert.ok(!text.includes("[Konfiguration fatal]"), text);
});

test("assertConfig: Begruessungslaut ohne Asset im public-Ordner verweigert den Boot", () => {
  const vorher = config.voice.elevenLabsInbound.begruessungslautEnabled;
  config.voice.elevenLabsInbound.begruessungslautEnabled = true;
  try {
    const { ergebnis, text } = lauf({ publicDir: "/nicht/vorhanden" });
    assert.equal(ergebnis, false);
    assert.match(
      text,
      /fehlt\/ungueltig: Begruessungslaut-Asset \(public\/.* fehlt - node scripts\/render-begruessungslaut\.mjs\)/,
    );
  } finally {
    config.voice.elevenLabsInbound.begruessungslautEnabled = vorher;
  }
});

test("assertConfig: gleiche Status- und Deploy-Token sind fatal, verschiedene nicht", () => {
  const gleich = lauf({ statusToken: "t", deployToken: "t" });
  assert.equal(gleich.ergebnis, false);
  assert.ok(
    gleich.text.includes(
      "  - HERMES_STATUS_TOKEN und HERMES_DEPLOY_TOKEN sind gleich - der Statusschluessel braucht einen eigenen Wert.",
    ),
    gleich.text,
  );
  assert.equal(lauf({ statusToken: "a", deployToken: "b" }).ergebnis, true);
  assert.equal(lauf({ statusToken: "", deployToken: "" }).ergebnis, true);
});

test("assertConfig: fehlender Alarmkanal bei aktivem Outbound ist fatal und kommt aus dem Alarm-Pruefer", () => {
  const { ergebnis, text } = lauf({
    platformAlertSmsTo: "",
    platformAlertMailTo: "",
    outageAlertWindowMs: 60000,
  });
  assert.equal(ergebnis, false);
  assert.match(text, /PLATFORM_ALERT_SMS_TO ist leer UND der Mail-Kanal/);
});

test("assertConfig: lokale Warnungen erscheinen ausserhalb des Hostings", () => {
  const { ergebnis, text } = lauf({ skipTwilioSignatureCheck: true, mcpAuth: "off" });
  assert.equal(ergebnis, true);
  assert.ok(
    text.includes(
      "[Sicherheit] SKIP_TWILIO_SIGNATURE_CHECK=true - /voice-Webhooks ungeprueft (nur lokal ok)!",
    ),
    text,
  );
  assert.ok(
    text.includes("[Sicherheit] MCP_AUTH=off - /mcp ohne jede Pruefung offen (nur lokale Demos)!"),
    text,
  );
  const still = lauf({});
  assert.ok(!still.text.includes("[Sicherheit]"), still.text);
});

test("assertConfig: unsicherer http-Issuer wird lokal gewarnt, Loopback nicht", () => {
  const warnung =
    "[Sicherheit] OAUTH_ISSUER_URL ist nicht https - nur fuer lokale Tests zulaessig (SSRF/MITM-Risiko)!";
  const offen = lauf({ mcpAuth: "oauth", oauthIssuerUrl: "http://evil.example" });
  assert.equal(offen.ergebnis, true);
  assert.ok(offen.text.includes(warnung), offen.text);
  const lokal = lauf({ mcpAuth: "oauth", oauthIssuerUrl: "http://localhost:3000" });
  assert.ok(!lokal.text.includes(warnung), lokal.text);
});

test("assertConfig: ausgeschalteter Nummernkauf sperrt den Start nicht", () => {
  assert.equal(lauf({ provisioningEnabled: false }).ergebnis, true);
  assert.equal(lauf({ provisioningEnabled: true }).ergebnis, true);
});

function zeilenMitNummernkauf(text) {
  return text.split("\n").filter((zeile) => zeile.includes("PROVISIONING_ENABLED"));
}

test("assertConfig: ausgeschalteter Nummernkauf ergibt genau einen Konfigurationshinweis, eingeschalteter keinen", () => {
  const aus = lauf({ provisioningEnabled: false });
  assert.equal(aus.ergebnis, true, "ausgeschalteter Nummernkauf bleibt ein Hinweis, kein Startfehler");
  const hinweiseAus = zeilenMitNummernkauf(aus.text).filter((zeile) => zeile.startsWith("[Konfiguration]"));
  assert.equal(
    hinweiseAus.length,
    1,
    `bei ausgeschaltetem Nummernkauf erwartet genau ein [Konfiguration]-Hinweis zu PROVISIONING_ENABLED, erhalten:\n${aus.text}`,
  );
  const an = lauf({ provisioningEnabled: true });
  assert.equal(an.ergebnis, true, "eingeschalteter Nummernkauf startet");
  assert.deepEqual(
    zeilenMitNummernkauf(an.text),
    [],
    `bei eingeschaltetem Nummernkauf erwartet kein Hinweis zu PROVISIONING_ENABLED, erhalten:\n${an.text}`,
  );
});

test("assertConfig: Hinweise zu Web-Login und Self-Service", () => {
  const selfService = lauf({ selfServiceEnabled: true, multiTenant: true });
  assert.ok(
    selfService.text.includes(
      "[Hinweis] SELF_SERVICE_ENABLED braucht den Web-Login (SESSION_SECRET) - sonst sind die /api/self-service/*-Routen nicht erreichbar.",
    ),
    selfService.text,
  );
  const bereit = lauf({
    selfServiceEnabled: true,
    multiTenant: true,
    sessionSecret: "s",
    databaseUrl: "postgres://x",
  });
  assert.equal(bereit.ergebnis, true);
  assert.ok(!bereit.text.includes("[Hinweis]"), bereit.text);
});

const PFLICHTZEILE_DATENBANK = "  - fehlt/ungueltig: DATABASE_URL";

function fatalZeilenOhneDatenbank(ueberschreibung) {
  let ergebnis;
  const zeilen = fehlerausgabeVon(() => {
    withConfigOverrides({ ...ueberschreibung, databaseUrl: "" }, () => {
      ergebnis = assertConfig();
    });
  });
  return { ergebnis, zeilen: zeilen.join("\n").split("\n") };
}

test("assertConfig: ohne Datenbankadresse steht genau die Pflichtzeile DATABASE_URL ohne Zusatz unter der Fatal-Meldung, mit und ohne Produktion", () => {
  for (const [name, lesen] of [
    ["ohne Produktion", () => fatalZeilenOhneDatenbank(BASIS)],
    ["Produktion", () => withProdEnv(() => fatalZeilenOhneDatenbank({ ...REQUIRED_OK_PROD, dashboardPassword: "geheim" }))],
  ]) {
    const { ergebnis, zeilen } = lesen();
    assert.equal(ergebnis, false, `${name}: Boot ohne DATABASE_URL wird verweigert`);
    assert.ok(zeilen.includes("[Konfiguration fatal] Boot wird verweigert:"), `${name}: ${zeilen.join("\n")}`);
    assert.ok(
      zeilen.includes(PFLICHTZEILE_DATENBANK),
      `${name}: erwartet die Pflichtzeile "fehlt/ungueltig: DATABASE_URL" ohne Klammerzusatz, erhalten:\n${zeilen.join("\n")}`,
    );
  }
});

test("assertConfig: ein gesetztes Sitzungsgeheimnis ergibt keinen Hinweis, dass der Web-Login etwas anderes braucht", () => {
  const zeilen = fehlerausgabeVon(() => {
    withConfigOverrides({ ...CONFIG_REQUIRED_OK, platformAlertSmsTo: "+15005550006", sessionSecret: "s" }, () => {
      assertConfig();
    });
  });
  const text = zeilen.join("\n");
  assert.ok(!text.includes("Web-Login braucht"), `erwartet kein Hinweis "Web-Login braucht ...", erhalten:\n${text}`);
});

test("assertConfig: die Fehlerliste der Umgebung bleibt ueber configFatalErrors lesbar und ist eine Kopie", () => {
  const liste = configFatalErrors();
  assert.ok(Array.isArray(liste));
  liste.push("x");
  assert.ok(!configFatalErrors().includes("x"));
});

test("assertConfig: im Hosting erscheinen die Nur-lokal-Warnungen nicht", () => {
  const vorher = process.env.RENDER_EXTERNAL_URL;
  process.env.RENDER_EXTERNAL_URL = "https://hermes.example";
  try {
    const { text } = lauf({
      skipTwilioSignatureCheck: true,
      mcpAuth: "off",
      oauthIssuerUrl: "http://evil.example",
    });
    assert.ok(!text.includes("(nur lokal ok)"), text);
    assert.ok(!text.includes("(nur lokale Demos)"), text);
    assert.ok(!text.includes("nur fuer lokale Tests zulaessig"), text);
  } finally {
    if (vorher === undefined) delete process.env.RENDER_EXTERNAL_URL;
    else process.env.RENDER_EXTERNAL_URL = vorher;
  }
});

test("assertConfig: Pflichtangabe Stripe-Webhook-Geheimnis verweigert den Boot mit Klartext", () => {
  const { ergebnis, text } = lauf({ stripeWebhookSecret: "" });
  assert.equal(ergebnis, false, "ohne STRIPE_WEBHOOK_SECRET wird der Start verweigert");
  assert.ok(text.includes("  - fehlt/ungueltig: STRIPE_WEBHOOK_SECRET"), text);
});
