const LESEFRIST_LAEUFT_AB_SQL = `CREATE FUNCTION lesefrist_laeuft_ab() RETURNS boolean LANGUAGE plpgsql AS $$
  BEGIN
    IF current_setting('lock_timeout') <> '0' THEN
      RAISE EXCEPTION 'canceling statement due to statement timeout' USING ERRCODE = 'query_canceled';
    END IF;
    RETURN true;
  END $$`;
const LESEFRIST_GILT_SQL = "CREATE POLICY lesefrist_laeuft_ab ON call AS RESTRICTIVE FOR SELECT USING (lesefrist_laeuft_ab())";
const LESEN_WIEDER_FREI_SQL = "DROP POLICY lesefrist_laeuft_ab ON call";
const FUNKTION_WEG_SQL = "DROP FUNCTION lesefrist_laeuft_ab()";

export async function anrufLesenDauertZuLange(sql) {
  await sql(LESEFRIST_LAEUFT_AB_SQL);
  await sql(LESEFRIST_GILT_SQL);
}

export async function anrufLesenWiederSchnell(sql) {
  await sql(LESEN_WIEDER_FREI_SQL);
  await sql(FUNKTION_WEG_SQL);
}
