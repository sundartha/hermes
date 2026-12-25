import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { ROOT } from "../helpers.js";
import { kindUmgebung } from "../gemeinsam/kind-umgebung.mjs";
import { pgSpeicherUmgebung } from "../gemeinsam/pg-start-umgebung.js";
import { skriptLauf } from "../gemeinsam/skript-lauf.js";
import { neueHermesDatenbank } from "../pg-helpers.js";
import { datenbankAdresse } from "../pglite-helfer.js";

const ZEITGRENZE_MS = 120_000;
const UNERREICHBAR = "postgres://127.0.0.1:1/hermes";
const HTTP_NOT_FOUND = 404;

async function runElNummern(args, env) {
  const { status: code, ausgabe: output } = await skriptLauf("el-nummern-registrierung.mjs", [process.execPath, "scripts/el-nummern-registrierung.mjs", ...args], {
    cwd: ROOT,
    env: kindUmgebung({ NODE_ENV: "test", ...env }),
  });
  return { code, output };
}

function startStubServer() {
  const treffer = [];
  const server = http.createServer((req, res) => {
    treffer.push(req.url);
    res.setHeader("content-type", "application/json");
    if (req.url.startsWith("/v1/convai/phone-numbers")) {
      res.end(JSON.stringify([]));
      return;
    }
    res.writeHead(HTTP_NOT_FOUND);
    res.end(JSON.stringify({ errors: [{ detail: `Stub kennt ${req.url} nicht` }] }));
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve({ server, treffer }));
  });
}

function stopStubServer(server) {
  return new Promise((resolve) => server.close(resolve));
}

async function mitDatenbank(arbeit) {
  const { adresse, schliessen } = await datenbankAdresse(await neueHermesDatenbank());
  try {
    return await arbeit(pgSpeicherUmgebung(adresse));
  } finally {
    await schliessen();
  }
}

test("el-nummern-registrierung.mjs: --anlegen ohne --ja-wirklich -> Exit 1, KEIN Netzzugriff", { timeout: ZEITGRENZE_MS }, async () => {
  const { server, treffer } = await startStubServer();
  try {
    const { port } = server.address();
    const { code, output } = await runElNummern(["--anlegen"], {
      ELEVENLABS_API_KEY: "stub-key",
      ELEVENLABS_API_BASE: `http://127.0.0.1:${port}`,
      ...pgSpeicherUmgebung(UNERREICHBAR),
    });
    assert.equal(code, 1, `Output:\n${output}`);
    assert.match(output, /Fehler \(fail-closed\)/);
    assert.match(output, /--anlegen verlangt zusaetzlich --ja-wirklich/);
    assert.equal(treffer.length, 0, "es darf kein einziger Anbieter-Request gestellt worden sein");
  } finally {
    await stopStubServer(server);
  }
});

test("el-nummern-registrierung.mjs: ohne ELEVENLABS_API_KEY -> Exit 1, KEIN Netzzugriff", { timeout: ZEITGRENZE_MS }, async () => {
  const { server, treffer } = await startStubServer();
  try {
    const { port } = server.address();
    const { code, output } = await runElNummern(["--pruefen"], {
      ELEVENLABS_API_BASE: `http://127.0.0.1:${port}`,
      ...pgSpeicherUmgebung(UNERREICHBAR),
    });
    assert.equal(code, 1, `Output:\n${output}`);
    assert.match(output, /Fehler \(fail-closed\)/);
    assert.match(output, /ELEVENLABS_API_KEY fehlt/);
    assert.equal(treffer.length, 0, "es darf kein einziger Anbieter-Request gestellt worden sein");
  } finally {
    await stopStubServer(server);
  }
});

test("el-nummern-registrierung.mjs: --anlegen ohne ELEVENLABS_AGENT_ID -> Exit 1, KEIN Netzzugriff (E5-03)", { timeout: ZEITGRENZE_MS }, async () => {
  const { server, treffer } = await startStubServer();
  try {
    const { port } = server.address();
    const { code, output } = await runElNummern(["--anlegen", "--ja-wirklich"], {
      ELEVENLABS_API_KEY: "stub-key",
      ELEVENLABS_API_BASE: `http://127.0.0.1:${port}`,
      ELEVENLABS_NUMBER_REGISTRATION_ENABLED: "true",
      TELNYX_SIP_TRUNK_USERNAME: "sip_user",
      TELNYX_SIP_TRUNK_PASSWORD: "sip_pass",
      ...pgSpeicherUmgebung(UNERREICHBAR),
    });
    assert.equal(code, 1, `Output:\n${output}`);
    assert.match(output, /Fehler \(fail-closed\)/);
    assert.match(output, /ELEVENLABS_AGENT_ID fehlt/);
    assert.equal(treffer.length, 0, "es darf kein einziger Anbieter-Request gestellt worden sein");
  } finally {
    await stopStubServer(server);
  }
});

test("el-nummern-registrierung.mjs: --pruefen gegen lokalen Stub (leerer Store) -> Exit 0, Zaehlzeile", { timeout: ZEITGRENZE_MS }, async () => {
  const { server, treffer } = await startStubServer();
  try {
    const { port } = server.address();
    const { code, output } = await mitDatenbank((datenbank) =>
      runElNummern(["--pruefen"], {
        ELEVENLABS_API_KEY: "stub-key",
        ELEVENLABS_API_BASE: `http://127.0.0.1:${port}`,
        ...datenbank,
      }),
    );
    assert.equal(code, 0, `Output:\n${output}`);
    assert.match(output, /0 von 0 aktiven DIDs ohne Registrierung, 0 abweichend, 0 Waise\(n\) beim Anbieter\./);
    assert.ok(treffer.some((url) => url.startsWith("/v1/convai/phone-numbers")), "die Nummernliste muss abgerufen worden sein");
  } finally {
    await stopStubServer(server);
  }
});
