import { BOOTSTRAP_TENANT_ID } from "../begriffe/mandant.ts";
import { KUNDENZUSTAND } from "../begriffe/abrechnung.ts";
import { fehlerText } from "../utils/fehler-text.ts";
import { MS_PER_DAY } from "../utils/timer.ts";
import { jetztMs } from "../utils/zeitquelle.ts";
import { inTransaktion } from "./kunde-sql.ts";

const FAELLIG = `abo_zustand = $1 AND suspended_at < $2 COLLATE "C" AND id <> $3
  AND (kundendaten_geloescht_am IS NULL OR kundendaten_geloescht_am < suspended_at COLLATE "C")`;
const FINDEN_SQL = `SELECT id FROM tenant WHERE ${FAELLIG} ORDER BY id`;
const SPERREN_SQL = `SELECT id FROM tenant WHERE ${FAELLIG} AND id = $4 FOR UPDATE`;
const LEEREN_SQL = `UPDATE tenant SET owner_name = NULL, first_name = NULL, private_number = NULL,
  newsletter_consent = NULL, newsletter_consent_at = NULL, newsletter_recipients = NULL, newsletter_confirm_mail_log = NULL,
  kundendaten_geloescht_am = $2 WHERE id = $1`;
const JE_TABELLE_SQL = ["settings", "profile", "calendar_event"].map((tabelle) => `DELETE FROM ${tabelle} WHERE tenant_id = $1`);

export const GELEERTE_FELDER = Object.freeze({
  ownerName: null,
  firstName: null,
  privateNumber: null,
  newsletterConsent: null,
  newsletterConsentAt: null,
  newsletterRecipients: null,
  newsletterConfirmMailLog: null,
});

interface Client {
  query: (sql: string, werte?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;
}

interface Runner {
  withClient: <T>(arbeit: (client: Client) => Promise<T>) => Promise<T>;
}

export async function kundendatenNachVertragsendeLoeschen(
  runner: Runner,
  tage: number,
  protokoll: Pick<Console, "error"> = console,
): Promise<string[]> {
  if (tage <= 0) return [];
  const faellig = [KUNDENZUSTAND.BEENDET, new Date(jetztMs() - tage * MS_PER_DAY).toISOString(), BOOTSTRAP_TENANT_ID];
  const { rows } = await runner.withClient((client) => client.query(FINDEN_SQL, faellig));
  const geloescht: string[] = [];
  for (const id of rows.map((zeile) => String(zeile["id"]))) {
    try {
      if (await einenLoeschen(runner, id, faellig)) geloescht.push(id);
    } catch (err) {
      protokoll.error(`[contract-end] Kundendaten loeschen fehlgeschlagen tenant=${id}: ${fehlerText(err)}`);
    }
  }
  return geloescht;
}

function einenLoeschen(runner: Runner, id: string, faellig: unknown[]): Promise<boolean> {
  return runner.withClient((client) =>
    inTransaktion(client, id, async () => {
      const gesperrt = await client.query(SPERREN_SQL, [...faellig, id]);
      if (gesperrt.rows.length === 0) return false;
      for (const sql of JE_TABELLE_SQL) await client.query(sql, [id]);
      await client.query(LEEREN_SQL, [id, new Date(jetztMs()).toISOString()]);
      return true;
    }),
  );
}
