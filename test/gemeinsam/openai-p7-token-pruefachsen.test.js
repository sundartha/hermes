import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { startIdp, mcpPost as post, MCP_AUDIENCE as AUDIENCE } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";

const HTTP_UNAUTHORIZED = 401;
const TOOLS_LIST_BODY = { jsonrpc: "2.0", id: 1, method: "tools/list" };
const FREMDER_ISSUER = "https://fremder-issuer.test";
const NBF_VORLAUF_SEK = 3600;
const MS_PRO_SEKUNDE = 1000;

let idp;
let srv;

before(async () => {
  idp = await startIdp();
  srv = await starteHermesAufTestdatenbank({
    env: {
      MCP_AUTH: "oauth",
      OAUTH_ISSUER_URL: idp.issuer,
      OAUTH_AUDIENCE: AUDIENCE,
      OWNER_IDP_SUBJECT: "user-1",
    },
  });
});

after(async () => {
  await srv?.stop();
  await idp?.close();
});

test("Ein Token eines fremden Ausstellers wird an /mcp mit 401 und dem Hinweis auf die Anmeldung abgelehnt", async () => {
  const token = await idp.sign({ email: "p7-t1@team.test" }, { iss: FREMDER_ISSUER });
  const res = await post(`${srv.localUrl}/mcp`, token, TOOLS_LIST_BODY);
  assert.equal(res.status, HTTP_UNAUTHORIZED);
  assert.match(res.headers.get("www-authenticate") ?? "", /^Bearer resource_metadata="/);
  assert.equal((await res.json()).jsonrpc, undefined, "der Aufruf darf kein Werkzeug erreichen");
});

test("Ein Token, das erst in einer Stunde gilt, wird an /mcp mit 401 abgelehnt", async () => {
  const nbf = Math.floor(Date.now() / MS_PRO_SEKUNDE) + NBF_VORLAUF_SEK;
  const token = await idp.sign({ email: "p7-t2@team.test", nbf });
  const res = await post(`${srv.localUrl}/mcp`, token, TOOLS_LIST_BODY);
  assert.equal(res.status, HTTP_UNAUTHORIZED);
});
