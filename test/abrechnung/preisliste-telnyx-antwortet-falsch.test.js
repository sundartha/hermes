import assert from "node:assert/strict";
import { after, test } from "node:test";

import { starteNachbau } from "../gemeinsam/nachbau.js";
import { PREISLISTE_ERFRAGEN } from "./preisliste-anbieter.js";

const DATEI_PFAD = "/telnyx/preisliste.csv";
const GESPERRT_XML = "<Error><Code>AccessDenied</Code></Error>";

const nachbau = await starteNachbau({ after });
process.env.TELNYX_API_BASE = nachbau.umgebungFuerHermes.TELNYX_API_BASE;
process.env.TELNYX_API_KEY = nachbau.umgebungFuerHermes.TELNYX_API_KEY;
const { preisliste } = await import("../../src/telephony/registry.ts");

test("Scheitert bei Telnyx die Frage nach der Preisliste mit 500, nennt der Fehler die Frage und den Status", async () => {
  await nachbau.bestelle({ ...PREISLISTE_ERFRAGEN, status: 500, inhalt: "" });
  await assert.rejects(preisliste().preislisteLink(), { message: "Telnyx preislisteLink fehlgeschlagen: HTTP 500" });
});

test("Nennt Telnyx keinen Link zur Preisliste, sagt der Fehler genau das", async () => {
  await nachbau.bestelle({ ...PREISLISTE_ERFRAGEN, status: 200, inhalt: JSON.stringify({ data: {} }) });
  await assert.rejects(preisliste().preislisteLink(), { message: "Telnyx preislisteLink: Antwort ohne Link zur Preisliste" });
});

test("Ist die Datei der Preisliste mit 403 gesperrt, nennt der Fehler den Status, statt den Text der Sperre als Preisliste zu lesen", async () => {
  await nachbau.bestelle({ methode: "GET", pfad: DATEI_PFAD, status: 403, inhalt: GESPERRT_XML });
  await assert.rejects(Array.fromAsync(preisliste().preislisteDatei(`${nachbau.url}${DATEI_PFAD}`)), {
    message: "Telnyx preislisteDatei fehlgeschlagen: HTTP 403",
  });
});
