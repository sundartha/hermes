import assert from "node:assert/strict";
import { test } from "node:test";

import { starteAttrappe } from "./attrappen-server.js";
import { calleeVon, elVon, hebeAb, legeAnruf, makeTelnyxSigner, neueAnrufNummer, vorspannUmgebung } from "./el-bein-attrappe.js";
import { warteBis } from "../pg-helpers.js";
import { mitHermesAufPostgres, postgresVorhanden } from "./hermes-mit-postgres.js";

const ZEITGRENZE_MS = 120_000;
const HTTP_OK = 200;
const HTTP_FEHLER = 500;
const AUDIO = Buffer.alloc(200_000, 0xab);
const INSTANZ_ANHANG = / instanz=\S+$/;
const SPERRE_SQL = `CREATE FUNCTION vorspann_gesperrt() RETURNS trigger AS $$ BEGIN
  IF NEW.aufgelegt IS DISTINCT FROM OLD.aufgelegt THEN RAISE EXCEPTION 'aufgelegt gesperrt'; END IF;
  IF NEW.stand IS DISTINCT FROM OLD.stand THEN RAISE EXCEPTION 'stand gesperrt'; END IF;
  RETURN NEW; END $$ LANGUAGE plpgsql;
  CREATE TRIGGER vorspann_gesperrt BEFORE UPDATE ON vorspann_zustand FOR EACH ROW EXECUTE FUNCTION vorspann_gesperrt()`;

function antworteAnbieter(anfrage, antwort, roh) {
  if (anfrage.url.startsWith("/v1/text-to-speech/")) {
    antwort.writeHead(HTTP_OK, { "content-type": "audio/mpeg" });
    return antwort.end(AUDIO);
  }
  const befehl = anfrage.url === "/v2/calls" ? JSON.parse(roh).command_id : "";
  const callId = befehl.replace(/^vorspann-/, "").replace(/-el$/, "");
  const bein = befehl.endsWith("-el") ? elVon(callId) : calleeVon(callId);
  antwort.writeHead(anfrage.url.endsWith("/actions/playback_start") ? HTTP_FEHLER : HTTP_OK, { "content-type": "application/json" });
  antwort.end(JSON.stringify({ data: { call_control_id: bein, result: "ok" } }));
}

const starteAnbieter = () =>
  starteAttrappe((anfrage, antwort) => {
    const teile = [];
    anfrage.on("data", (stueck) => teile.push(stueck));
    anfrage.on("end", () => antworteAnbieter(anfrage, antwort, Buffer.concat(teile).toString()));
  });

test("Vorspann-Ablauf: scheitern Wiedergabe und Zustandsschreiben, nennt jede Fehlerzeile Schritt, Anruf und Fehlertext (#6174)", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (!postgresVorhanden()) return;
  const signer = makeTelnyxSigner();
  const attrappe = await starteAnbieter();
  t.after(() => attrappe.close());
  const env = vorspannUmgebung({ attrappe, signer, publicUrl: "https://fehlerzeilen.agent.test", kennung: "fehlerzeilen" });
  await mitHermesAufPostgres(t, { env }, async ({ srv, sql }) => {
    const callId = await legeAnruf(srv, neueAnrufNummer(0));
    await sql(SPERRE_SQL);
    assert.equal((await hebeAb(srv, signer, callId)).status, HTTP_OK);
    const erwartet = [
      `[el-vorspann] zustand fehlgeschlagen call=${callId}: stand gesperrt`,
      `[el-vorspann] abheben fehlgeschlagen call=${callId}: Telnyx playbackStart fehlgeschlagen: HTTP 500`,
      `[el-vorspann] zustand fehlgeschlagen call=${callId}: aufgelegt gesperrt`,
    ];
    const fehlerzeilen = () => srv.stdout.split("\n").map((zeile) => zeile.replace(INSTANZ_ANHANG, ""));
    const instanz = { quellen: [srv.ereignisse], kind: srv.child, ausgabe: () => srv.stdout };
    await warteBis(t, instanz, () => erwartet.every((soll) => fehlerzeilen().some((zeile) => zeile.startsWith(soll))));
    assert.ok(fehlerzeilen().includes(erwartet[0]));
    assert.ok(fehlerzeilen().includes(erwartet.at(-1)));
  });
});
