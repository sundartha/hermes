import { createServer } from "node:http";
import { env } from "node:process";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { mitVerbindung } from "../gemeinsam/postgres-datenbank.js";

createServer((_anfrage, antwort) => antwort.end("ok")).listen(env.PORT, "127.0.0.1");

await abrufMitFrist(`${env.ELEVENLABS_API_BASE}/v1/convai/phone-numbers`);
await mitVerbindung(env.DATABASE_URL, async (verbindung) => {
  await verbindung.query("SELECT set_config('app.current_tenant', 'bestand-999', false)");
  await verbindung.query("UPDATE number SET el_inbound_trunk_belegt_at = now(), el_inbound_trunk_zugang_fp = 'beim Start geschrieben' WHERE id = 'nummer-999'");
});
