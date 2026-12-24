import assert from "node:assert/strict";
import { test } from "node:test";

import { OTLP_MESSWERTE_TOKEN } from "../gemeinsam/erfundene-geheimnisse.js";
import { startEmpfaenger } from "../gemeinsam/otlp-empfaenger.js";
import { seedState } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufPglite } from "../pg-helpers.js";
import {
  LOESCHEN_GESPERRT_TEXT,
  MINUTENTAKT_AUF_SIGNAL,
  MINUTE_MS,
  STUNDE_MS,
  beendetOhneSchliessen,
  machTranskripteLesbar,
  machTranskripteUnlesbar,
  sperreLoeschen,
  starteMinutenlauf,
  ueberfaelligImNaechstenExport,
  zeilenMit,
} from "./transkript-lauf-hilfen.js";
import { transkriptGeschlossen } from "./transkript-protokoll.js";

const ZEITGRENZE_MS = 180_000;
const UEBER_24_STUNDEN_MS = 24 * STUNDE_MS + MINUTE_MS;
const UEBER_WARTE_MELDUNG_MS = 6000;

const callId = (name) => `call_8794_meldung_${name}`;
const ohneSchliessen = (srv, name) =>
  beendetOhneSchliessen(srv.sql, {
    callId: callId(name),
    tenantId: BOOTSTRAP_TENANT_ID,
    endeVorMs: UEBER_24_STUNDEN_MS,
  });
const fehlzeilen = (srv) => zeilenMit(srv.stdout, LOESCHEN_GESPERRT_TEXT);

async function mitHermes(env, ablauf) {
  const srv = await starteHermesAufPglite({
    seed: seedState({ settings: { allowSummaries: false } }),
    env: { ...env, ...MINUTENTAKT_AUF_SIGNAL },
  });
  try {
    await ablauf(srv);
  } finally {
    await srv.stop();
  }
}

async function laufBisZurFehlzeile(t, srv, anzahl) {
  starteMinutenlauf(srv);
  await srv.warteBis(t, () => fehlzeilen(srv).length >= anzahl);
}

test(
  "kann der Minutenlauf die faelligen Transkripte nicht einmal lesen, zaehlt hermes.transcript.overdue den Kunden trotzdem mit 1, und ist die Tabelle wieder lesbar, loescht der naechste Lauf",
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
      for (const name of ["unlesbar_1", "unlesbar_2"]) await ohneSchliessen(srv, name);
      await machTranskripteUnlesbar(srv.sql);

      starteMinutenlauf(srv);
      await srv.warteBis(t, () =>
        srv.stdout.includes(`[transkript] Lauf fuer Mandant ${BOOTSTRAP_TENANT_ID} fehlgeschlagen`),
      );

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
        "der Lauf, der nichts lesen konnte, zaehlt den Kunden mit faelliger Arbeit als ein ueberfaelliges Transkript; der Lauf danach loescht und zaehlt nichts",
      );
    });
  },
);

test(
  "nach einem geloeschten Transkript meldet Hermes auch 6 s spaeter nicht, das Loeschen warte auf eine Sperre",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    await mitHermes({}, async (srv) => {
      await ohneSchliessen(srv, "frei");
      await ohneSchliessen(srv, "gesperrt");
      await sperreLoeschen(srv.sql, [callId("gesperrt")]);
      await srv.uhr.anhalten();

      starteMinutenlauf(srv);
      await srv.warteBis(
        t,
        async () => fehlzeilen(srv).length >= 1 && transkriptGeschlossen(srv.sql, callId("frei")),
      );
      await srv.uhr.vorstellen(UEBER_WARTE_MELDUNG_MS);
      await laufBisZurFehlzeile(t, srv, 2);

      assert.deepEqual(
        zeilenMit(srv.stdout, "[transkript] loeschen wartet"),
        [],
        "ein Loeschversuch, der schon beendet ist, meldet keine wartende Sperre",
      );
    });
  },
);

test(
  "ohne Messwert-Export zaehlt Hermes ein nicht geloeschtes Transkript, ohne einen Messfehler zu melden",
  { timeout: ZEITGRENZE_MS },
  async (t) => {
    await mitHermes({}, async (srv) => {
      await ohneSchliessen(srv, "gesperrt");
      await sperreLoeschen(srv.sql, [callId("gesperrt")]);

      await laufBisZurFehlzeile(t, srv, 1);
      await laufBisZurFehlzeile(t, srv, 2);

      assert.deepEqual(
        zeilenMit(srv.stdout, "[betriebsmessung]"),
        [],
        "ohne METRIKEN_OTLP_URL bleibt das Zaehlen still",
      );
    });
  },
);
