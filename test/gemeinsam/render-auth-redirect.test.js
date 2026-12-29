import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { parse } from "yaml";

const blueprint = parse(readFileSync(new URL("../../render.yaml", import.meta.url), "utf8"));
const website = blueprint.services.find((dienst) => dienst.name === "hermes-web");
const regelnFuer = (quelle) => website.routes.filter((regel) => regel.source === quelle);

test("Wer auf sundartha.com einen Link unter /auth/ öffnet, landet bei derselben Adresse auf app.sundartha.com", () => {
  assert.deepEqual(regelnFuer("/auth/*"), [
    { type: "redirect", source: "/auth/*", destination: "https://app.sundartha.com/auth/*" },
  ]);
});

test("Wer auf sundartha.com eine Adresse unter /app/ öffnet, bekommt die App-Seite", () => {
  assert.deepEqual(regelnFuer("/app/*"), [{ type: "rewrite", source: "/app/*", destination: "/app/index.html" }]);
});

test("Die Links der Website und die Weiterleitung von /auth/ führen zur selben Anmeldung auf app.sundartha.com", () => {
  const gatewayUrl = website.envVars.find((variable) => variable.key === "PUBLIC_GATEWAY_URL").value;
  const [weiterleitung] = regelnFuer("/auth/*");
  assert.deepEqual(
    { links: new URL(gatewayUrl).origin, weiterleitung: new URL(weiterleitung.destination).origin },
    { links: "https://app.sundartha.com", weiterleitung: "https://app.sundartha.com" },
  );
});
