import assert from "node:assert/strict";
import { test } from "node:test";

import { OTLP_MESSWERTE_TOKEN } from "../gemeinsam/erfundene-geheimnisse.js";
import { startEmpfaenger } from "../gemeinsam/otlp-empfaenger.js";
import { seedState } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID, starteHermesAufTestdatenbank } from "../pg-helpers.js";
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
  ueberfaelligWerte,
  zeilenMit,
} from "./transkript-lauf-hilfen.js";
import { transkriptGeschlossen } from "./transkript-protokoll.js";

const ZEITGRENZE_MS = 180_000;
const UEBER_24_STUNDEN_MS = 24 * STUNDE_MS + MINUTE_MS;
const UEBER_WARTE_MELDUNG_MS = 6000;

const callId = (name) => `call_8794_meldung_${name}`;
const ZWEITER_KUNDE = "kunde_8794_zwei";
const ohneSchliessen = (srv, name, tenantId = BOOTSTRAP_TENANT_ID) =>
  beendetOhneSchliessen(srv.sql, {
    callId: callId(name),
    tenantId,
    endeVorMs: UEBER_24_STUNDEN_MS,
  });
const fehlzeilen = (srv) => zeilenMit(srv.stdout, LOESCHEN_GESPERRT_TEXT);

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

async function laufBisZurFehlzeile(t, srv, anzahl) {
  starteMinutenlauf(srv);
  await srv.warteBis(t, () => fehlzeilen(srv).length >= anzahl);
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
