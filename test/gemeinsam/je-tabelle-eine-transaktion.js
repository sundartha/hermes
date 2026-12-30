export const jeTabelleEineTransaktion = (befehle, { ausser = [] } = {}) => `DO $d$ DECLARE tabelle text; BEGIN
  FOR tabelle IN SELECT tablename FROM pg_tables WHERE schemaname = current_schema() AND tablename <> ALL ('{${ausser.join(",")}}') LOOP
    ${befehle.map((befehl) => `EXECUTE format('${befehl}', tabelle);`).join("\n    ")}
    COMMIT;
  END LOOP; END $d$`;
