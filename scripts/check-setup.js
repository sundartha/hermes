#!/usr/bin/env node
import { config, configFatalErrors, fehlendeLlmEinstellungen } from "../src/config.ts";
import { createLlmProvider } from "../src/elevenlabs/llm/registry.ts";
import { forcedTool } from "../src/elevenlabs/llm/tool-choice.ts";
import * as store from "../src/store/eingang.ts";
import { nummerndaten } from "../src/nummern/eingang.ts";
import { BOOTSTRAP_TENANT_ID } from "../src/begriffe/mandant.ts";
import { ersetzeLogGeheimnisse, fehlerText } from "../src/utils/eingang.ts";

const PROBE_FRIST_MS = 30_000;
const PROBE_MAX_TOKENS = 500;
const PROBE_WERKZEUG = {
  name: "probe_bestaetigen",
  description: "Bestaetigt, dass Werkzeugaufrufe funktionieren.",
  parameters: { type: "object", properties: {} },
};

await store.oeffneSpeicher();
const ownerNumber = (await nummerndaten.aktiveNummerVon(BOOTSTRAP_TENANT_ID))?.e164 || "";

let pass = 0,
  fail = 0,
  warn = 0;
const ok = (m) => {
  pass++;
  console.log("  \x1b[32m✓\x1b[0m " + m);
};
const bad = (m, hint) => {
  fail++;
  console.log("  \x1b[31m✗\x1b[0m " + m + (hint ? "\n      → " + hint : ""));
};
const wrn = (m, hint) => {
  warn++;
  console.log("  \x1b[33m!\x1b[0m " + m + (hint ? "\n      → " + hint : ""));
};
const h = (t) => console.log("\n\x1b[1m" + t + "\x1b[0m");

console.log("\n═══ Hermes — Setup-Check ═══");

h("1. Konfiguration (.env)");
const konfigurationsFehler = [...configFatalErrors(), ...fehlendeLlmEinstellungen().map((name) => `${name} fehlt`)];
for (const meldung of konfigurationsFehler) bad(meldung);
ownerNumber
  ? ok(`Owner-Nummer (Store): ${ownerNumber}`)
  : bad("Keine aktive Owner-Nummer im Store", "npm run seed-owner-number -- <e164> telnyx");
config.server.publicUrl && !config.server.publicUrl.includes("CHANGE-ME")
  ? ok(`PUBLIC_URL: ${config.server.publicUrl}`)
  : bad(
      "PUBLIC_URL fehlt oder ist Platzhalter",
      "ngrok http " + config.server.port + " starten und URL eintragen",
    );
ok("Outbound-Freigabe: per-Tenant-Verifikation (Abo+KYC); keine statische Allowlist mehr");
if (config.safety.allowedCountryCodes.includes("*")) {
  wrn(
    "Laender-Gate: alle Laendervorwahlen erlaubt (*)",
    "Bewusst? Das Land-Gate ist damit aus - nur Denylist + Stundenlimit + Verifikation bremsen",
  );
} else {
  ok(`Laender-Gate: ${config.safety.allowedCountryCodes.join(", ")}`);
}
config.safety.maxCallsPerHour > 0
  ? ok(`Max. Outbound-Calls/Stunde: ${config.safety.maxCallsPerHour}`)
  : wrn(
      `MAX_CALLS_PER_HOUR ist ${config.safety.maxCallsPerHour}`,
      "0 oder ungueltig -> jeder Outbound-Call wird gesperrt (Not-Aus)",
    );
if (config.auth.mcpAuth === "oauth") {
  config.auth.oauthIssuerUrl
    ? ok(`MCP-Auth: oauth (Issuer ${config.auth.oauthIssuerUrl})`)
    : bad("MCP_AUTH=oauth, aber OAUTH_ISSUER_URL fehlt");
} else if (config.auth.mcpAuth === "off") {
  wrn("MCP-Auth: off", "/mcp ist OHNE jede Pruefung offen - nur fuer lokale Demos!");
} else if (config.auth.mcpAuth === "token" || config.auth.mcpAuthToken) {
  config.auth.mcpAuthToken
    ? ok("MCP-Auth: statisches Bearer-Token gesetzt")
    : bad("MCP_AUTH=token, aber MCP_AUTH_TOKEN fehlt");
} else {
  wrn(
    "MCP-Auth: leer ohne Token",
    "/mcp ist nur von localhost erreichbar - claude.ai-Connector braucht MCP_AUTH_TOKEN oder MCP_AUTH=oauth",
  );
}

h(`2. KI-Anbieter (${config.llm.llmProvider})`);
async function pruefeModell(model) {
  try {
    const { toolCalls } = await createLlmProvider({ requestTimeoutMs: PROBE_FRIST_MS }).complete({
      model,
      maxTokens: PROBE_MAX_TOKENS,
      messages: [{ role: "user", content: `Rufe das Werkzeug ${PROBE_WERKZEUG.name} auf.` }],
      tools: [PROBE_WERKZEUG],
      toolChoice: forcedTool(PROBE_WERKZEUG.name),
    });
    toolCalls.some(({ name }) => name === PROBE_WERKZEUG.name)
      ? ok(`Modell antwortet: ${model}`)
      : bad(
          `Modell '${model}' ruft das verlangte Werkzeug nicht auf`,
          "Hermes braucht das fuer Uebersetzung und Anrufvorbereitung - anderes Modell waehlen oder LLM_EXTRA_BODY pruefen",
        );
  } catch (err) {
    bad(
      `Modell '${model}': ${ersetzeLogGeheimnisse(fehlerText(err))}`,
      "Schluessel, Adresse und Modellnamen in .env pruefen",
    );
  }
}
if (konfigurationsFehler.length === 0) {
  await Promise.all([...new Set([config.llm.llmModel, config.llm.briefingModel])].map(pruefeModell));
} else {
  wrn("Keine Probeanfrage", "Erst die Konfigurationsfehler oben beheben");
}

h("4. Oeffentlicher Tunnel (ngrok)");
if (config.server.publicUrl && !config.server.publicUrl.includes("CHANGE-ME")) {
  try {
    const [pub, loc] = await Promise.all([
      fetch(`${config.server.publicUrl}/api/state`, { headers: { "ngrok-skip-browser-warning": "1" } })
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null),
      fetch(`http://localhost:${config.server.port}/api/state`)
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null),
    ]);
    if (!loc) {
      wrn("Gateway laeuft lokal nicht", "Erst 'npm start', dann diesen Check erneut ausfuehren");
    } else if (!pub) {
      bad(
        "PUBLIC_URL antwortet nicht",
        "Laeuft ngrok? URL gewechselt? (ngrok-Free-URLs aendern sich bei jedem Start)",
      );
    } else if (pub.agent?.number === loc.agent?.number && pub.usage?.calls === loc.usage?.calls) {
      ok(
        "Tunnel zeigt auf dieses Gateway - Telefonie-Provider & Claude-Connector koennen durchgreifen",
      );
    } else {
      wrn(
        "PUBLIC_URL antwortet, scheint aber ein anderer Server zu sein",
        "ngrok-URL und PUBLIC_URL abgleichen",
      );
    }
  } catch (e) {
    bad("Tunnel-Check fehlgeschlagen: " + e.message);
  }
}

if (config.auth.mcpAuth === "oauth") {
  h("5. MCP-OAuth (Resource Server)");
  if (config.auth.oauthIssuerUrl) {
    let jwksUri = null;
    for (const p of [
      "/.well-known/openid-configuration",
      "/.well-known/oauth-authorization-server",
    ]) {
      try {
        const r = await fetch(`${config.auth.oauthIssuerUrl}${p}`);
        if (r.ok) {
          const meta = await r.json();
          if (meta.jwks_uri) {
            jwksUri = meta.jwks_uri;
            break;
          }
        }
      } catch {
      }
    }
    jwksUri
      ? ok(`IdP erreichbar, jwks_uri: ${jwksUri}`)
      : bad("IdP-Metadata nicht erreichbar oder ohne jwks_uri", "OAUTH_ISSUER_URL pruefen");
  }
  try {
    const base = `http://localhost:${config.server.port}`;
    const meta = await fetch(`${base}/.well-known/oauth-protected-resource`)
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null);
    if (!meta) {
      wrn(
        "Gateway laeuft lokal nicht oder liefert keine Metadata",
        "Erst 'npm start', dann erneut pruefen",
      );
    } else {
      meta.authorization_servers?.includes(config.auth.oauthIssuerUrl)
        ? ok("Gateway-Metadata zeigt auf den Issuer")
        : bad("Gateway-Metadata-authorization_servers passt nicht zum Issuer");
      const noTok = await fetch(`${base}/mcp`, { method: "POST" }).catch(() => null);
      noTok && noTok.status === 401 && noTok.headers.get("www-authenticate")
        ? ok("/mcp ohne Token -> 401 + WWW-Authenticate")
        : bad(
            `/mcp ohne Token liefert ${noTok ? noTok.status : "(kein Response)"}`,
            "Erwartet 401 mit WWW-Authenticate",
          );
    }
  } catch (e) {
    bad("Gateway-OAuth-Check fehlgeschlagen: " + e.message);
  }
}

console.log(
  `\n═══ Ergebnis: \x1b[32m${pass} ok\x1b[0m, \x1b[33m${warn} Warnungen\x1b[0m, \x1b[31m${fail} Fehler\x1b[0m ═══`,
);
console.log(
  fail === 0
    ? "Bereit fuer die Demo." + (warn ? " (Warnungen oben lesen)" : "")
    : "Erst die Fehler oben beheben, dann erneut: npm run check",
);
console.log();
process.exit(fail ? 1 : 0);
