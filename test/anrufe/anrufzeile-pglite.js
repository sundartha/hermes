const ANRUFZEILE_FRIST_MS = 4000;
const ANRUFZEILE_SPALTEN = `id, status, call_control_id AS "callControlId",
  elevenlabs_conversation_id AS "elevenlabsConversationId", bridged_at AS "bridgedAt",
  billed_at AS "billedAt", summary`;

async function zeilenBis(srv, abfrage, genug) {
  const frist = AbortSignal.timeout(ANRUFZEILE_FRIST_MS);
  let { rows } = await srv.sql(abfrage.text, abfrage.werte);
  while (!genug(rows)) {
    if (frist.aborted) throw new Error(`Anrufzeile nicht erreicht:\n${JSON.stringify(rows)}`);
    await new Promise(setImmediate);
    ({ rows } = await srv.sql(abfrage.text, abfrage.werte));
  }
  return rows;
}

export async function anrufVonKundeBis(srv, kunde, genug) {
  const abfrage = { text: `SELECT ${ANRUFZEILE_SPALTEN} FROM call WHERE tenant_id = $1 ORDER BY seq`, werte: [kunde] };
  const [anruf] = await zeilenBis(srv, abfrage, ([erster]) => Boolean(erster) && genug(erster));
  return anruf;
}

export async function anrufBis(srv, callId, genug) {
  const abfrage = { text: `SELECT ${ANRUFZEILE_SPALTEN} FROM call WHERE id = $1`, werte: [callId] };
  const [anruf] = await zeilenBis(srv, abfrage, ([zeile]) => Boolean(zeile) && genug(zeile));
  return anruf;
}
