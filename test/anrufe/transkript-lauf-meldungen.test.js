import assert from "node:assert/strict";
import { test } from "node:test";

import { halteDatenbankAn } from "../gemeinsam/datenbank-stoerung.js";
import { OTLP_MESSWERTE_TOKEN } from "../gemeinsam/erfundene-geheimnisse.js";
import { warteAuf } from "../gemeinsam/instanz-ausgabe.js";
import { startEmpfaenger } from "../gemeinsam/otlp-empfaenger.js";
import { seedState } from "../helpers.js";
import { uhrAnhalten, uhrVorstellen } from "../helpers/test-uhr.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufTestdatenbank } from "../pg-helpers.js";
import {
  MINUTENTAKT_AUF_SIGNAL,
  MINUTE_MS,
  STUNDE_MS,
  beendetOhneSchliessen,
  machTranskripteLesbar,
  machTranskripteUnlesbar,
  starteMinutenlauf,
  ueberfaelligImNaechstenExport,
  ueberfaelligWerte,
  zeilenMit,
} from "./transkript-lauf-hilfen.js";
import { transkriptGeschlossen } from "./transkript-protokoll.js";

const ZEITGRENZE_MS = 180_000;
const UEBER_24_STUNDEN_MS = 24 * STUNDE_MS + MINUTE_MS;
const WARTE_MELDUNG_NACH_MS = 5000;

const callId = (name) => `call_8794_meldung_${name}`;
const ZWEITER_KUNDE = "kunde_8794_zwei";
const ohneSchliessen = (srv, name, tenantId = BOOTSTRAP_TENANT_ID) =>
  beendetOhneSchliessen(srv.sql, {
    callId: callId(name),
    tenantId,
    endeVorMs: UEBER_24_STUNDEN_MS,
  });
const warteMeldungen = (srv) => zeilenMit(srv.stdout, "[transkript] loeschen wartet");

async function mitHermes(env, ablauf) {
  const srv = await starteHermesAufTestdatenbank({
    seed: seedState({ settings: { allowSummaries: false } }),
    env: { ...env, ...MINUTENTAKT_AUF_SIGNAL },
  });
  try {
    await ablauf(srv);
  } finally {
    await srv.stop();
  }
}

async function loeschenHaengt(t, srv, { name, waehrenddessen }) {
  await ohneSchliessen(srv, name);
  const halt = await halteDatenbankAn(t, srv, { tabelle: "transcript_segment", bei: "DELETE", wenn: `OLD.call_id = '${callId(name)}'` });
  const lauf = srv.hintergrund.starte("transkript");
  try {
    await halt.erreicht(t);
    await waehrenddessen();
  } finally {
    await halt.beheben();
    await lauf;
  }
}

test(
  "kann der Minutenlauf die faelligen Transkripte nicht einmal lesen, steigt hermes.transcript.overdue trotzdem um 1, egal wie viele Kunden warten, und ist die Tabelle wieder lesbar, loescht der naechste Lauf",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    const empfaenger = await startEmpfaenger();
    t.after(() => empfaenger.stop());
    const env = {
      METRIKEN_OTLP_URL: empfaenger.url,
      METRIKEN_OTLP_TOKEN: OTLP_MESSWERTE_TOKEN,
      METRIKEN_INTERVALL_MS: "50",
    };
    await mitHermes(env, async (srv) => {
      await srv.sql("INSERT INTO tenant (id, status) VALUES ($1, 'active')", [ZWEITER_KUNDE]);
      await ohneSchliessen(srv, "unlesbar_1");
      await ohneSchliessen(srv, "unlesbar_2", ZWEITER_KUNDE);
      await machTranskripteUnlesbar(srv.sql);

      starteMinutenlauf(srv);
      await srv.warteBis(t, () => ueberfaelligWerte(empfaenger.exporte).some((wert) => wert > 0), [empfaenger.ereignisse]);

      await machTranskripteLesbar(srv.sql);
      starteMinutenlauf(srv);
      await srv.warteBis(
        t,
        async () =>
          (await transkriptGeschlossen(srv.sql, callId("unlesbar_1"))) &&
          transkriptGeschlossen(srv.sql, callId("unlesbar_2")),
      );

      assert.equal(
        await ueberfaelligImNaechstenExport({ t, srv, empfaenger }),
        1,
        "der Lauf, der nichts lesen konnte, zaehlt genau einmal, auch wenn zwei Kunden faellige Transkripte haben; der Lauf danach loescht und zaehlt nichts",
      );
    });
  },
);

test(
  "Haengt das Loeschen eines Transkripts 5 s an einer Sperre, bekommt der Betreiber genau eine Meldung mit diesem Anruf; ist es vorher fertig, bekommt er keine",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    await mitHermes({}, async (srv) => {
      await uhrAnhalten(srv);

      await loeschenHaengt(t, srv, { name: "rechtzeitig", waehrenddessen: () => uhrVorstellen(srv, WARTE_MELDUNG_NACH_MS - 1) });
      await loeschenHaengt(t, srv, {
        name: "zu_lange",
        waehrenddessen: async () => {
          await uhrVorstellen(srv, WARTE_MELDUNG_NACH_MS);
          await warteAuf(
            () => `die Meldung, dass das Loeschen von ${callId("zu_lange")} seit 5 s wartet`,
            (signal) => srv.warteBis({ signal }, () => warteMeldungen(srv).some((zeile) => zeile.endsWith(callId("zu_lange")))),
            t.signal,
          );
        },
      });

      assert.deepEqual(warteMeldungen(srv), [`[transkript] loeschen wartet auf eine Sperre seit 5s call=${callId("zu_lange")}`]);
    });
  },
);
