import { test } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { mcpPost, readToolResult, externalIp, BASE_ENV, stdioServerTransport } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const EXTERNAL_IP = externalIp();

const INITIALIZE_BODY = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "test-client", version: "0.0.1" },
  },
};

const HTTP_OK = 200;

async function stdioServerInfo() {
  const { transport } = stdioServerTransport();
  const client = new Client({ name: "mcp-server-icon", version: "0.0.1" });
  try {
    await client.connect(transport);
    return client.getServerVersion();
  } finally {
    await client.close();
  }
}

const DATA_URI_PREFIX = "data:image/png;base64,";
const MAX_DATA_URI_CHARS = 64_000;

async function serverInfoVon(srv) {
  const res = await mcpPost(`${srv.localUrl}/mcp`, null, INITIALIZE_BODY);
  assert.equal(res.status, HTTP_OK);
  const { serverInfo } = await readToolResult(res);
  return serverInfo;
}

test("Name und Logo von Hermes im KI-Assistenten", async (t) => {
  const srv = await starteHermesAufTestdatenbank();
  t.after(() => srv.stop());
  const serverInfo = await serverInfoVon(srv);

  await t.test("Claude Desktop über stdio bekommt dieselben Angaben und Logos wie ein Assistent über POST /mcp", async () => {
    assert.deepEqual(await stdioServerInfo(), serverInfo);
  });

  await t.test("Ein Assistent bekommt zuerst das eingebettete Logo, dann eine Adresse, unter der Hermes dasselbe als PNG ausliefert", async () => {
    const [embedded, hosted] = serverInfo.icons;
    assert.ok(embedded.src.startsWith(DATA_URI_PREFIX), "icons[0] ist ein PNG-data-URI");
    const decoded = Buffer.from(embedded.src.slice(DATA_URI_PREFIX.length), "base64");
    assert.deepEqual(decoded.subarray(0, 8), PNG_SIGNATURE);
    assert.ok(embedded.src.length < MAX_DATA_URI_CHARS, `das eingebettete Logo hat ${embedded.src.length} Zeichen, erlaubt sind weniger als ${MAX_DATA_URI_CHARS}`);
    assert.equal(embedded.mimeType, "image/png");
    assert.deepEqual(embedded.sizes, ["128x128"]);
    assert.deepEqual(hosted, { src: `${BASE_ENV.PUBLIC_URL}/brand/hermes-icon.png`, mimeType: "image/png", sizes: ["1024x1024"] });
    assert.equal(serverInfo.websiteUrl, "https://sundartha.com");

    const bild = await abrufMitFrist(`${srv.localUrl}${new URL(hosted.src).pathname}`);
    assert.equal(bild.status, HTTP_OK);
    assert.equal(bild.headers.get("content-type"), "image/png");
    assert.deepEqual(Buffer.from(await bild.arrayBuffer()).subarray(0, 8), PNG_SIGNATURE);
  });
});

test(
  "T-T3-AC6b: /brand/-Assets bleiben erreichbar (Produktions-Fall: DASHBOARD_PASSWORD gesetzt, externe IP)",
  { skip: !EXTERNAL_IP && "keine externe Interface-IP" },
  async () => {
    const srv = await starteHermesAufTestdatenbank({ env: { DASHBOARD_PASSWORD: "super-geheim-pw" } });
    try {
      const res = await abrufMitFrist(`${srv.externalUrl}/brand/hermes-icon.png`);
      assert.equal(res.status, 200, "das Icon liegt oeffentlich unter public/, keine Ausnahme noetig");
      assert.equal(res.headers.get("content-type"), "image/png");
      const favicon = await abrufMitFrist(`${srv.externalUrl}/favicon.ico`);
      assert.equal(favicon.status, 200, "favicon.ico muss erreichbar sein");
      const guarded = await abrufMitFrist(`${srv.externalUrl}/api/state`);
      assert.equal(guarded.status, 403, "andere Routen bleiben scharf (internalOnly)");
    } finally {
      await srv.stop();
    }
  },
);
