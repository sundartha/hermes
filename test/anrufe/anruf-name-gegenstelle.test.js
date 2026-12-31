import assert from "node:assert/strict";
import { test } from "node:test";
import { satzAusAuftrag } from "../helpers/begruessungssatz.js";

import { registerTools } from "../../src/mcp/mcp-tools.js";
import { starteAttrappe } from "./attrappen-server.js";
import { mitTexterzeugung } from "../helpers/texterzeugung.js";

const AUFTRAG = "Ich möchte einen Haarschnitt für Donnerstagvormittag buchen.";

function werkzeugeOhneServer() {
  const handlers = new Map();
  const konfig = new Map();
  registerTools(
    {
      registerTool: (name, config, handler) => {
        handlers.set(name, handler);
        konfig.set(name, config);
      },
      registerResource() {},
    },
    mitTexterzeugung({ identity: null }),
  );
  return { handlers, konfig };
}

async function mitGateway(aktion) {
  const empfangen = [];
  const attrappe = await starteAttrappe((anfrage, antwortStrom) => {
    const teile = [];
    anfrage.on("data", (teil) => teile.push(teil));
    anfrage.on("end", () => {
      empfangen.push(Buffer.concat(teile).toString());
      antwortStrom.writeHead(200, { "content-type": "application/json" });
      antwortStrom.end(JSON.stringify({ callId: "call_n1", startedAt: "2026-11-18T08:00:00.000Z" }));
    });
  });
  const vorher = process.env.GATEWAY_URL;
  process.env.GATEWAY_URL = attrappe.url;
  try {
    return await aktion(werkzeugeOhneServer(), empfangen);
  } finally {
    if (vorher === undefined) delete process.env.GATEWAY_URL;
    else process.env.GATEWAY_URL = vorher;
    await attrappe.close();
  }
}

const starte = (zusatz) => async ({ handlers }) =>
  (await handlers.get("place_call")({ to: "+49 211 5550142", objective: AUFTRAG, opening_sentence: satzAusAuftrag(AUFTRAG), language: "de", ...zusatz })).structuredContent;

test("anruf-name-gegenstelle K3: der Name der Gegenstelle geht mit dem Auftrag an den Server", async () => {
  const gesendet = await mitGateway(async (werkzeuge, empfangen) => {
    await starte({ recipient_name: "Salon Mia" })(werkzeuge);
    return empfangen.map((koerper) => JSON.parse(koerper).recipient_name);
  });
  assert.deepEqual(gesendet, ["Salon Mia"]);
});

test("anruf-name-gegenstelle K3: das Eingabefeld ist optional und auf 80 Zeichen begrenzt", async () => {
  const { konfig } = werkzeugeOhneServer();
  const feld = konfig.get("place_call").inputSchema.recipient_name;
  assert.equal(feld.isOptional(), true);
  assert.equal(feld.safeParse("a".repeat(80)).success, true);
  assert.equal(feld.safeParse("a".repeat(81)).success, false);
  const { outputSchema } = konfig.get("place_call");
  assert.equal(outputSchema.recipient_name.isNullable(), true);
});
