import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { HSTS_HEADER_VALUE } from "../../src/utils/middleware.ts";
import { ROOT } from "../helpers.js";

const RENDER_YAML = path.join(ROOT, "render.yaml");

function staticServiceHeaderWert(blueprint, headerName) {
  const muster = new RegExp(`name:\\s*${headerName}\\s*\\n\\s*value:\\s*(.+)`, "i");
  const treffer = muster.exec(blueprint);
  return treffer ? treffer[1].trim().replace(/^["']|["']$/g, "") : null;
}

test("SEC-P5: HSTS-Wert ist in Gateway und render.yaml derselbe", () => {
  const blueprint = fs.readFileSync(RENDER_YAML, "utf8");
  assert.equal(
    staticServiceHeaderWert(blueprint, "Strict-Transport-Security"),
    HSTS_HEADER_VALUE,
    "render.yaml und src/utils/middleware.ts muessen denselben HSTS-Wert tragen",
  );
});

test("SEC-P5: der Static-Service behaelt script-src 'self' ohne 'unsafe-inline'", () => {
  const blueprint = fs.readFileSync(RENDER_YAML, "utf8");
  const csp = staticServiceHeaderWert(blueprint, "Content-Security-Policy");
  assert.ok(csp, "render.yaml fuehrt keine Content-Security-Policy");
  assert.match(csp, /script-src 'self'/);
  assert.doesNotMatch(csp, /script-src[^;]*unsafe-inline/);
  assert.doesNotMatch(csp, /unsafe-eval/);
});

function richtlinie(csp) {
  const teile = csp.split(";").map((teil) => teil.trim().split(/\s+/));
  const benannt = teile.filter(([name]) => name);
  return Object.fromEntries(benannt.map(([name, ...quellen]) => [name, quellen.join(" ")]));
}

test("Website-CSP: Stile und Bilder wie in der App, Skripte nur vom eigenen Server, Verbindungen nur zur App, für die Besucherzählung zu Pirsch und für das Gespräch zu ElevenLabs, keine fremde Schriftquelle", () => {
  const csp = staticServiceHeaderWert(fs.readFileSync(RENDER_YAML, "utf8"), "Content-Security-Policy");
  assert.ok(csp, "render.yaml fuehrt keine Content-Security-Policy");
  const direktiven = richtlinie(csp);
  assert.equal(direktiven["style-src"], "'self' 'unsafe-inline'", "style-src der Website");
  assert.equal(direktiven["img-src"], "'self' data:", "img-src der Website");
  assert.equal(direktiven["script-src"], "'self'", "script-src der Website bleibt beim eigenen Server");
  assert.deepEqual(
    direktiven["connect-src"].split(" ").sort(),
    [
      "'self'",
      "https://api.elevenlabs.io",
      "https://api.pirsch.io",
      "https://app.sundartha.com",
      "https://livekit.rtc.elevenlabs.io",
      "wss://livekit.rtc.elevenlabs.io",
    ],
    "connect-src der Website",
  );
  assert.equal(direktiven["default-src"], "'self'", "default-src der Website bleibt");
  assert.doesNotMatch(csp, /fonts\.googleapis\.com/, "Die Website laedt nichts von fonts.googleapis.com");
});
