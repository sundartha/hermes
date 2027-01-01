import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { startIdp, mcpPost, MCP_AUDIENCE as AUDIENCE } from "../helpers.js";
import { starteHermesAufTestdatenbank, starteHermesAufTestdatenbankBisAbbruch } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const HTTP_OK = 200;
const HTTP_UNAUTHORIZED = 401;
const RESOURCE_METADATA_HINWEIS = /resource_metadata="https:\/\/agent\.test\/\.well-known\/oauth-protected-resource"/;

const werkzeugeAbfragen = (url, token) => mcpPost(`${url}/mcp`, token, { jsonrpc: "2.0", id: 1, method: "tools/list" });

let idp;
let srv;

before(async () => {
  idp = await startIdp();
  srv = await starteHermesAufTestdatenbank({
    env: { MCP_AUTH: "oauth", OAUTH_ISSUER_URL: idp.issuer, OAUTH_AUDIENCE: AUDIENCE, OWNER_IDP_SUBJECT: "user-1" },
  });
});

after(async () => {
  await srv?.stop();
  await idp?.close();
});

test("MCP_AUTH=oauth: Die Metadaten der Resource nennen ohne Anmeldung den Issuer und die Audience", async () => {
  const res = await abrufMitFrist(`${srv.localUrl}/.well-known/oauth-protected-resource`);
  assert.equal(res.status, HTTP_OK);
  assert.equal(res.headers.get("www-authenticate"), null);
  const { authorization_servers: issuer, resource } = await res.json();
  assert.deepEqual({ issuer, resource }, { issuer: [idp.issuer], resource: AUDIENCE });
});

test("MCP_AUTH=oauth: Die Metadaten stehen auch unter dem Pfad mit /mcp", async () => {
  const res = await abrufMitFrist(`${srv.localUrl}/.well-known/oauth-protected-resource/mcp`);
  assert.equal(res.status, HTTP_OK);
});

for (const [fall, token] of [
  ["ohne Token", () => null],
  ["mit einem Token, das keines ist,", () => "abc.def.ghi"],
  ["mit abgelaufenem Token", () => idp.sign({ email: "exp@team.test" }, { exp: "-1m" })],
  ["mit einem Token ohne Ablaufzeit", () => idp.sign({ email: "noexp@team.test" }, { exp: null })],
  ["mit einem Token für eine andere Audience", () => idp.sign({ email: "aud@team.test" }, { aud: "https://anderes.test/mcp" })],
  ["mit einem Token, das ein fremder Schlüssel signiert hat,", () => idp.sign({ email: "sig@team.test" }, { key: idp.wrongKey })],
]) {
  test(`MCP_AUTH=oauth: Ein Aufruf ${fall} bekommt 401 mit dem Hinweis auf die Metadaten und kein Ergebnis`, async () => {
    const res = await werkzeugeAbfragen(srv.localUrl, await token());
    assert.equal(res.status, HTTP_UNAUTHORIZED);
    assert.match(res.headers.get("www-authenticate") ?? "", RESOURCE_METADATA_HINWEIS);
    assert.doesNotMatch(await res.text(), /"result"/);
  });
}

test("MCP_AUTH=oauth: Ein gültiges Token bekommt 200 mit Ergebnis", async () => {
  const res = await werkzeugeAbfragen(srv.localUrl, await idp.sign({ email: "alice@team.test" }));
  assert.equal(res.status, HTTP_OK);
  assert.match(await res.text(), /"result"/);
});

test("MCP_AUTH=oauth: Ein gültiges Token bekommt auch mit zwei Leerzeichen nach Bearer 200 mit Ergebnis", async () => {
  const token = await idp.sign({ email: "alice@team.test" });
  const res = await werkzeugeAbfragen(srv.localUrl, ` ${token}`);
  assert.equal(res.status, HTTP_OK);
  assert.match(await res.text(), /"result"/);
});

test("MCP_AUTH=oauth: divergenter OAUTH_AUDIENCE -> Boot verweigert (exit 1)", async () => {
  const { code, output } = await starteHermesAufTestdatenbankBisAbbruch({
    env: {
      MCP_AUTH: "oauth",
      OAUTH_ISSUER_URL: "https://idp.test",
      OAUTH_AUDIENCE: "https://workos-resource.example/mcp",
    },
  });
  assert.equal(code, 1, `erwartet exit 1, Output:\n${output}`);
  assert.match(output, /\[boot\] Start abgebrochen/);
  assert.match(output, /OAUTH_AUDIENCE/);
  assert.doesNotMatch(output, /Gateway laeuft/, "darf NICHT gestartet sein");
});

test("MCP_AUTH=oauth: JWKS-Discovery faellt auf oauth-authorization-server zurueck (WorkOS-Stil), ein gueltiges Token wird akzeptiert", async () => {
  const workos = await startIdp({ metadataPath: "/.well-known/oauth-authorization-server" });
  const rueckfall = await starteHermesAufTestdatenbank({
    env: { MCP_AUTH: "oauth", OAUTH_ISSUER_URL: workos.issuer, OAUTH_AUDIENCE: AUDIENCE },
  });
  try {
    const res = await werkzeugeAbfragen(rueckfall.localUrl, await workos.sign({ email: "bob@team.test" }));
    assert.equal(res.status, HTTP_OK);
    assert.match(await res.text(), /"result"/);
  } finally {
    await rueckfall.stop();
    await workos.close();
  }
});

test("MCP_AUTH=off: /mcp offen (nur lokale Demos)", async () => {
  const offen = await starteHermesAufTestdatenbank({ env: { MCP_AUTH: "off" } });
  try {
    const res = await werkzeugeAbfragen(offen.localUrl, null);
    assert.notEqual(res.status, HTTP_UNAUTHORIZED);
  } finally {
    await offen.stop();
  }
});
