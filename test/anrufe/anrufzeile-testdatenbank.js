const ANRUFZEILE_SPALTEN = `id, status, call_control_id AS "callControlId",
  elevenlabs_conversation_id AS "elevenlabsConversationId", bridged_at AS "bridgedAt",
  billed_at AS "billedAt", summary`;

function ersteZeileWenn({ t, srv, quellen = [] }, abfrage, genug) {
  return srv.warteBis(
    t,
    async () => {
      const [zeile] = (await srv.sql(abfrage.text, abfrage.werte)).rows;
      return Boolean(zeile) && genug(zeile) && zeile;
    },
    quellen,
  );
}

export function anrufVonKundeErreicht(warten, kunde, genug) {
  const abfrage = { text: `SELECT ${ANRUFZEILE_SPALTEN} FROM call WHERE tenant_id = $1 ORDER BY seq`, werte: [kunde] };
  return ersteZeileWenn(warten, abfrage, genug);
}

export function anrufErreicht(warten, callId, genug) {
  const abfrage = { text: `SELECT ${ANRUFZEILE_SPALTEN} FROM call WHERE id = $1`, werte: [callId] };
  return ersteZeileWenn(warten, abfrage, genug);
}
