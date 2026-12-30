import { test } from "node:test";
import assert from "node:assert/strict";
import { externalIp, mcpPost, readToolResult, seedState, seedCall } from "../helpers.js";
import { maskNumber } from "../../src/utils/eingang.ts";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { BOOTSTRAP_TENANT_ID, starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { starteAbbrechendeAttrappe } from "./vorspann-fahrzeug.js";

const ZEITGRENZE_MS = 120_000;
const EXTERNAL_IP = externalIp();
const postJson = (url, body) =>
  abrufMitFrist(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

const countMatches = (text, re) => (text.match(new RegExp(re, "g")) || []).length;
const sternImMuster = (text) => text.replace(/\*/g, "\\*");

test("Audit-Zeilen fuer Call-Aktionen und Settings", async (t) => {
  const abbrechend = await starteAbbrechendeAttrappe("audit", [BOOTSTRAP_TENANT_ID]);
  const srv = await starteHermesAufTestdatenbank({
    env: { ...abbrechend.env, ALLOWED_NUMBERS: "+4915112345678" },
    seed: seedState({ calls: [seedCall({ id: "call_audit1", to: "+4915199999999" })] }),
  });
  try {
    await t.test("place_call: genau eine Zeile mit Aktion + IP + Ziel", { timeout: ZEITGRENZE_MS }, async (t) => {
      const res = await postJson(`${srv.localUrl}/api/calls`, {
        to: "+4915112345678",
        objective: "Termin",
        opening_sentence: "Es geht um Folgendes: Termin.",
      });
      assert.equal(res.status, 500);
      await srv.warteBis(t, () => new RegExp(`\\[audit\\] place_call ip=\\S+ to=${sternImMuster(maskNumber("+4915112345678"))}`).test(srv.stdout));
      assert.equal(
        countMatches(srv.stdout, `\\[audit\\] place_call ip=\\S+ to=${sternImMuster(maskNumber("+4915112345678"))}`),
        1,
      );
      assert.equal(srv.stdout.includes("4915112345678"), false);
    });

    await t.test("place_call_denied: Denylist-Ablehnung wird auditiert", { timeout: ZEITGRENZE_MS }, async (t) => {
      const res = await postJson(`${srv.localUrl}/api/calls`, {
        to: "+4990090012345",
        objective: "Termin",
        opening_sentence: "Es geht um Folgendes: Termin.",
      });
      assert.equal(res.status, 403);
      await srv.warteBis(t, () => new RegExp(`\\[audit\\] place_call_denied ip=\\S+ to=${sternImMuster(maskNumber("+4990090012345"))} grund=denylist`).test(srv.stdout));
      assert.equal(
        countMatches(
          srv.stdout,
          `\\[audit\\] place_call_denied ip=\\S+ to=${sternImMuster(maskNumber("+4990090012345"))} grund=denylist`,
        ),
        1,
      );
      assert.equal(srv.stdout.includes("4990090012345"), false);
    });

    await t.test("cancel_call: genau eine Zeile", { timeout: ZEITGRENZE_MS }, async (t) => {
      const res = await postJson(`${srv.localUrl}/api/calls/call_audit1/cancel`, {});
      assert.equal(res.status, 200);
      await srv.warteBis(t, () => /\[audit\] cancel_call ip=\S+ call=call_audit1/.test(srv.stdout));
      assert.equal(countMatches(srv.stdout, "\\[audit\\] cancel_call ip=\\S+ call=call_audit1"), 1);
    });

  } finally {
    await srv.stop();
    await abbrechend.close();
  }
});

test("Audit-Zeilen fuer fehlgeschlagene Auth-Versuche", async (t) => {
  const srv = await starteHermesAufTestdatenbank({
    env: { MCP_AUTH_TOKEN: "geheimes-mcp-token" },
  });
  try {
    await t.test(
      "abgelehnter externer Zugriff -> genau eine Audit-Zeile",
      { skip: !EXTERNAL_IP && "keine externe Interface-IP", timeout: ZEITGRENZE_MS },
      async (t) => {
        const res = await abrufMitFrist(`${srv.externalUrl}/api/state`);
        assert.equal(res.status, 403);
        await srv.warteBis(t, () => /\[audit\] auth_failed ip=\S+ path=\/api\/state grund=not_local/.test(srv.stdout));
        assert.equal(
          countMatches(srv.stdout, "\\[audit\\] auth_failed ip=\\S+ path=/api/state grund=not_local"),
          1,
        );
      },
    );

    await t.test("MCP-Fehlversuch -> genau eine Zeile", { timeout: ZEITGRENZE_MS }, async (t) => {
      const res = await abrufMitFrist(`${srv.localUrl}/mcp`, {
        method: "POST",
        headers: { Authorization: "Bearer falsches-token" },
      });
      assert.equal(res.status, 401);
      await srv.warteBis(t, () => /\[audit\] auth_failed ip=\S+ path=\/mcp/.test(srv.stdout));
      assert.equal(countMatches(srv.stdout, "\\[audit\\] auth_failed ip=\\S+ path=/mcp"), 1);
    });
  } finally {
    await srv.stop();
  }
});

test("Meldet sich ein Assistent mit richtigem oder falschem MCP-Token an, steht keines der beiden im Log", { timeout: ZEITGRENZE_MS }, async (t) => {
  const srv = await starteHermesAufTestdatenbank({ env: { MCP_AUTH_TOKEN: "geheimes-mcp-token" } });
  try {
    const werkzeugliste = { jsonrpc: "2.0", id: 1, method: "tools/list" };
    const angenommen = await mcpPost(`${srv.localUrl}/mcp`, "geheimes-mcp-token", werkzeugliste);
    assert.equal(angenommen.status, 200);
    await readToolResult(angenommen);
    const abgelehnt = await mcpPost(`${srv.localUrl}/mcp`, "falsches-token", werkzeugliste);
    assert.equal(abgelehnt.status, 401);
    await srv.warteBis(t, () => /\[audit\] auth_failed ip=\S+ path=\/mcp/.test(srv.stdout));
    assert.equal(srv.stdout.includes("geheimes-mcp-token"), false, "das richtige Token steht im Klartext im Log");
    assert.equal(srv.stdout.includes("falsches-token"), false, "das falsche Token steht im Klartext im Log");
  } finally {
    await srv.stop();
  }
});
