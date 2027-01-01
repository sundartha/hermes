export const MENGE_SQL = (teiler: string): string => `CASE
    WHEN answered_at IS NOT NULL AND ended_at IS NOT NULL
      AND answered_at ~ '[T ][0-9]{2}:[0-9]{2}(:[0-9]{2}([.][0-9]+)?)?(Z|[+-][0-9]{2}:[0-9]{2})$' AND ended_at ~ '[T ][0-9]{2}:[0-9]{2}(:[0-9]{2}([.][0-9]+)?)?(Z|[+-][0-9]{2}:[0-9]{2})$'
      AND pg_input_is_valid(answered_at, 'timestamptz') AND pg_input_is_valid(ended_at, 'timestamptz')
    THEN CEIL(EXTRACT(EPOCH FROM (date_trunc('milliseconds', ended_at::timestamptz) - date_trunc('milliseconds', answered_at::timestamptz))) / ${teiler}::numeric) * minutenfaktor
    ELSE 0 END`;
