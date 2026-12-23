import assert from "node:assert/strict";

export const MIGRATION = { version: "55", name: "0055_kunden_indizes_ohne_transaktion" };

export const KUNDEN_INDIZES = {
  call_tenant_seq_idx: "CREATE INDEX call_tenant_seq_idx ON public.call USING btree (tenant_id, seq DESC)",
  call_tenant_aktiv_idx: "CREATE INDEX call_tenant_aktiv_idx ON public.call USING btree (tenant_id) WHERE (status = 'active'::text)",
  call_tenant_started_at_idx: 'CREATE INDEX call_tenant_started_at_idx ON public.call USING btree (tenant_id, started_at COLLATE "C")',
  transcript_segment_call_idx: "CREATE INDEX transcript_segment_call_idx ON public.transcript_segment USING btree (call_id, id)",
  transcript_segment_tenant_idx: "CREATE INDEX transcript_segment_tenant_idx ON public.transcript_segment USING btree (tenant_id, id)",
  usage_event_tenant_idx: "CREATE INDEX usage_event_tenant_idx ON public.usage_event USING btree (tenant_id, id)",
  usage_event_call_idx: "CREATE INDEX usage_event_call_idx ON public.usage_event USING btree (call_id)",
  action_item_tenant_seq_idx: "CREATE INDEX action_item_tenant_seq_idx ON public.action_item USING btree (tenant_id, seq DESC)",
  action_item_call_idx: "CREATE INDEX action_item_call_idx ON public.action_item USING btree (call_id, seq)",
  notification_tenant_seq_idx: "CREATE INDEX notification_tenant_seq_idx ON public.notification USING btree (tenant_id, seq DESC)",
  number_tenant_idx: "CREATE INDEX number_tenant_idx ON public.number USING btree (tenant_id)",
};
export const INDIZES_OHNE_LESEWEG = ["call_cost_evidence_tenant_idx"];
export const INDEX_NAMEN = Object.keys(KUNDEN_INDIZES);
export const TABELLEN = ["call", "transcript_segment", "usage_event", "action_item", "notification", "number", "call_cost_evidence"];

const INDIZES_SQL = `SELECT i.indexname, i.indexdef, x.indisvalid
  FROM pg_indexes i
  JOIN pg_class c ON c.relname = i.indexname
  JOIN pg_index x ON x.indexrelid = c.oid
  WHERE i.schemaname = 'public' AND i.tablename = ANY($1)
  ORDER BY i.indexname`;
const GLEICHWERTIGE_SQL = `SELECT array_agg(c.relname ORDER BY c.relname) AS namen
  FROM pg_index x JOIN pg_class c ON c.oid = x.indexrelid JOIN pg_class t ON t.oid = x.indrelid
  WHERE t.relname = ANY($1)
  GROUP BY x.indrelid, x.indkey::text, x.indcollation::text, x.indoption::text, coalesce(pg_get_expr(x.indpred, x.indrelid), '')
  HAVING count(*) > 1`;
const EINGETRAGEN_SQL = "SELECT version::text AS version, name FROM schema_migrations WHERE version = $1";

export async function indizesUndEintragEntfernen(abfrage) {
  for (const name of INDEX_NAMEN) await abfrage(`DROP INDEX IF EXISTS ${name}`);
  await abfrage("DELETE FROM schema_migrations WHERE version = $1", [Number(MIGRATION.version)]);
}

export async function kundenIndizes(abfrage) {
  const { rows } = await abfrage(INDIZES_SQL, [TABELLEN]);
  return rows.filter((zeile) => INDEX_NAMEN.includes(zeile.indexname));
}

export function indizesSindAngelegt(zeilen) {
  assert.deepEqual(
    Object.fromEntries(zeilen.map((zeile) => [zeile.indexname, zeile.indexdef])),
    KUNDEN_INDIZES,
    "jeder Index je Kunde steht genau einmal mit seiner Definition da",
  );
  assert.equal(zeilen.length, INDEX_NAMEN.length, "kein Index je Kunde steht doppelt da");
  for (const zeile of zeilen) assert.equal(zeile.indisvalid, true, `${zeile.indexname} ist gültig`);
}

export async function entfernteIndizesFehlen(abfrage) {
  const { rows } = await abfrage("SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND indexname = ANY($1)", [INDIZES_OHNE_LESEWEG]);
  assert.deepEqual(rows, [], "ein Index ohne Leseweg steht nicht in der Datenbank");
}

export async function migrationEinmalEingetragen(abfrage) {
  const { rows } = await abfrage(EINGETRAGEN_SQL, [Number(MIGRATION.version)]);
  assert.deepEqual(rows, [MIGRATION], "schema_migrations trägt die Migration der Indizes genau einmal");
}

export async function keineGleichwertigenIndizes(abfrage) {
  const { rows } = await abfrage(GLEICHWERTIGE_SQL, [TABELLEN]);
  assert.deepEqual(rows, [], "kein Index deckt dieselben Spalten wie ein anderer auf derselben Tabelle");
}
