let zaehler = 0;

async function mitZaehler(sql, name) {
  await sql(`CREATE SEQUENCE ${name}_zaehler`);
  return async () => {
    const { rows } = await sql(`SELECT CASE WHEN is_called THEN last_value ELSE 0 END::int AS anzahl FROM ${name}_zaehler`);
    return rows[0].anzahl;
  };
}

export async function endeSchreibenScheitert(sql, callId, { nurEinmal = false } = {}) {
  const name = `ende_scheitert_${(zaehler += 1)}`;
  const versuche = await mitZaehler(sql, name);
  await sql(`CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$ BEGIN
    IF nextval('${name}_zaehler') ${nurEinmal ? "= 1" : "> 0"} THEN RAISE EXCEPTION 'Testaufbau: Ende nicht speicherbar'; END IF;
    RETURN NEW; END $$`);
  await sql(`CREATE TRIGGER ${name} BEFORE UPDATE OF status ON call FOR EACH ROW
    WHEN (OLD.status = 'active' AND NEW.status <> 'active' AND NEW.id = '${callId}') EXECUTE FUNCTION ${name}()`);
  return { versuche, beheben: () => sql(`DROP TRIGGER ${name} ON call`) };
}

export async function andereInstanzSpeichertEndeZuerst(sql, callId, { status, grund, endeUm }) {
  const name = `andere_instanz_${(zaehler += 1)}`;
  await sql(`CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$ BEGIN
    UPDATE call SET status = '${status}', failure_reason = '${grund}', ended_at = '${endeUm}' WHERE id = OLD.id;
    RETURN NULL; END $$`);
  await sql(`CREATE TRIGGER ${name} BEFORE UPDATE OF status ON call FOR EACH ROW
    WHEN (pg_trigger_depth() = 0 AND OLD.status = 'active' AND NEW.status <> 'active' AND NEW.id = '${callId}') EXECUTE FUNCTION ${name}()`);
}

export async function lesenDesAnrufsScheitertEinmal(sql, callId, { beimZugriff }) {
  const name = `lesen_scheitert_${(zaehler += 1)}`;
  const zugriffe = await mitZaehler(sql, name);
  await sql(`CREATE FUNCTION ${name}(gelesen text) RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER AS $$ BEGIN
    IF gelesen = '${callId}' AND nextval('${name}_zaehler') = ${beimZugriff} THEN RAISE EXCEPTION 'Testaufbau: Anruf nicht lesbar'; END IF;
    RETURN true; END $$`);
  await sql(`CREATE POLICY ${name} ON call AS RESTRICTIVE FOR SELECT USING (${name}(id))`);
  return { gescheitert: async () => (await zugriffe()) >= beimZugriff, beheben: () => sql(`DROP POLICY ${name} ON call`) };
}

export async function erstesLesenNachDemEndeScheitert(sql, callId) {
  const name = `lesen_nach_ende_scheitert_${(zaehler += 1)}`;
  const versuche = await mitZaehler(sql, name);
  await sql(`CREATE FUNCTION ${name}(gelesen text) RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER AS $$ BEGIN
    IF gelesen <> '${callId}' OR (SELECT status FROM call WHERE id = gelesen) = 'active' THEN RETURN true; END IF;
    IF nextval('${name}_zaehler') = 1 THEN RAISE EXCEPTION 'Testaufbau: Anruf nicht lesbar'; END IF;
    RETURN true; END $$`);
  await sql(`CREATE POLICY ${name} ON call AS RESTRICTIVE FOR SELECT USING (${name}(id))`);
  return { versuche, beheben: () => sql(`DROP POLICY ${name} ON call`) };
}

export async function posteingangSpeichernScheitert(sql, callId) {
  const name = `posteingang_scheitert_${(zaehler += 1)}`;
  const versuche = await mitZaehler(sql, name);
  await sql(`CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$ BEGIN
    PERFORM nextval('${name}_zaehler');
    RAISE EXCEPTION 'Testaufbau: Posteingang nicht speicherbar'; END $$`);
  await sql(`CREATE TRIGGER ${name} BEFORE UPDATE ON call FOR EACH ROW
    WHEN (NEW.id = '${callId}' AND OLD.inbox_entry_at IS NULL AND NEW.inbox_entry_at IS NOT NULL) EXECUTE FUNCTION ${name}()`);
  return { versuche, beheben: () => sql(`DROP TRIGGER ${name} ON call`) };
}

export async function auflegewunschErledigenScheitert(sql, leitung) {
  const name = `erledigen_scheitert_${(zaehler += 1)}`;
  const versuche = await mitZaehler(sql, name);
  await sql(`CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$ BEGIN
    PERFORM nextval('${name}_zaehler');
    RAISE EXCEPTION 'Testaufbau: Auflegewunsch nicht loeschbar'; END $$`);
  await sql(`CREATE TRIGGER ${name} BEFORE DELETE ON leitung_auflegen FOR EACH ROW
    WHEN (OLD.leitung = '${leitung}') EXECUTE FUNCTION ${name}()`);
  return { versuche, beheben: () => sql(`DROP TRIGGER ${name} ON leitung_auflegen`) };
}

export async function auflegewunschSpeichernScheitert(sql, leitung, { nurBeimAuflegen = false } = {}) {
  const name = `auflegewunsch_scheitert_${(zaehler += 1)}`;
  const versuche = await mitZaehler(sql, name);
  await sql(`CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$ BEGIN
    PERFORM nextval('${name}_zaehler');
    RAISE EXCEPTION 'Testaufbau: Auflegewunsch nicht speicherbar'; END $$`);
  await sql(`CREATE TRIGGER ${name} BEFORE INSERT ON leitung_auflegen FOR EACH ROW
    WHEN (NEW.leitung = '${leitung}'${nurBeimAuflegen ? " AND NEW.versuche = 1" : ""}) EXECUTE FUNCTION ${name}()`);
  return { versuche, beheben: () => sql(`DROP TRIGGER ${name} ON leitung_auflegen`) };
}
