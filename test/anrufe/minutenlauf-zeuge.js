import { randomUUID } from "node:crypto";

import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { starteMinutenlauf } from "./transkript-lauf-hilfen.js";

const ZEUGE_ANLEGEN_SQL = `WITH anruf AS (
    INSERT INTO call (id, tenant_id, stream_token, direction, status, from_e164, to_e164, goal, started_at, ended_at, max_duration_s, provider, elevenlabs_conversation_id)
    VALUES ($1::text, $2, 'tok_' || $1, 'outbound', 'failed', '+15005550006', '+4915112348555', 'Termin vereinbaren', $3, $3, 600, 'telnyx', 'conv_' || $1)
    RETURNING id, tenant_id)
  INSERT INTO anruf_kosten (call_id, tenant_id, elevenlabs_mikro_usd, elevenlabs_loeschen_offen) SELECT id, tenant_id, 0, true FROM anruf`;
const ZEUGE_DURCH_SQL = "SELECT NOT elevenlabs_loeschen_offen AS durch FROM anruf_kosten WHERE call_id = $1";

export async function legeZuletztBeendetenZeugenAn(srv, { beendetUm }) {
  const zeuge = `call_zeuge_${randomUUID()}`;
  await srv.sql(ZEUGE_ANLEGEN_SQL, [zeuge, BOOTSTRAP_TENANT_ID, beendetUm]);
  return zeuge;
}

export async function beginneMinutenlauf(srv, angaben) {
  const zeuge = await legeZuletztBeendetenZeugenAn(srv, angaben);
  starteMinutenlauf(srv);
  return zeuge;
}

export async function zeugeIstDurch(srv, zeuge) {
  const { rows: [{ durch }] } = await srv.sql(ZEUGE_DURCH_SQL, [zeuge]);
  return durch;
}

export const bisMinutenlaufFertig = (t, srv, zeuge) => srv.warteBis(t, () => zeugeIstDurch(srv, zeuge));
