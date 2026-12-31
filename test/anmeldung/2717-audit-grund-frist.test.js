import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { startIdp, seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const ZEITGRENZE_MS = 120_000;


const HTTP_UNAUTHORIZED = 401;

async function startStummenIdp() {
  const sockets = new Set();
  const server = http.createServer((req, res) => {
    if (req.url !== "/.well-known/oauth-authorization-server") res.writeHead(404).end();
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return {
    issuer: `http://127.0.0.1:${server.address().port}`,
    close: () => {
      for (const socket of sockets) socket.destroy();
      return new Promise((r) => server.close(r));
    },
  };
}

const oauthEnv = (idp) => ({ MCP_AUTH: "oauth", OAUTH_ISSUER_URL: idp.issuer, MULTI_TENANT: "true" });

test("Antwortet der Anmeldedienst nicht, bekommt der Assistent an /mcp 401 mit invalid_token statt endlos zu warten", { timeout: ZEITGRENZE_MS }, async () => {
  const idp = await startStummenIdp();
  const signierer = await startIdp();
  const srv = await starteHermesAufTestdatenbank({ env: oauthEnv(idp), seed: seedState({}) });
  try {
    const token = await signierer.sign({ sub: "user-1" });
    const res = await abrufMitFrist(
      `${srv.localUrl}/mcp`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          Accept: "application/json, text/event-stream",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }),
      },
    );
    assert.equal(res.status, HTTP_UNAUTHORIZED);
    assert.match(res.headers.get("www-authenticate"), /error="invalid_token"/);
    assert.deepEqual(await res.json(), { error: "Token-Pruefung fehlgeschlagen" });
  } finally {
    await srv.stop();
    await idp.close();
    await signierer.close();
  }
});
