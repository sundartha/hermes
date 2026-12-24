let laufenderMandant = 0;

export function offeneAenderungFuerDenFlush(speicher) {
  laufenderMandant += 1;
  speicher.load().tenants.push({ id: `t_flush_${String(process.pid)}_${String(laufenderMandant)}`, status: "active" });
}

export const FLUSH_HINDERNIS = /tenant/;

export function hindernisFuerDenFlush(speicher) {
  laufenderMandant += 1;
  const kaputt = { id: `t_flush_hindernis_${String(process.pid)}_${String(laufenderMandant)}`, status: null };
  speicher.load().tenants.push(kaputt);
  return () => {
    const { tenants } = speicher.load();
    tenants.splice(tenants.indexOf(kaputt), 1);
  };
}
