import assert from "node:assert/strict";
import { mock } from "node:test";

let laufenderMandant = 0;

const FLUSH_HINDERNIS = /tenant/;

export async function flushScheitertAn(speicher) {
  const meldung = mock.method(console, "error", () => {});
  try {
    await speicher.save();
    const texte = meldung.mock.calls.map(({ arguments: teile }) => teile.join(" "));
    assert.ok(texte.some((text) => text.startsWith("[pg] Flush fehlgeschlagen:") && FLUSH_HINDERNIS.test(text)), texte.join("\n"));
  } finally {
    meldung.mock.restore();
  }
}

export function hindernisFuerDenFlush(speicher) {
  laufenderMandant += 1;
  const kaputt = { id: `t_flush_hindernis_${String(process.pid)}_${String(laufenderMandant)}`, status: null };
  speicher.load().tenants.push(kaputt);
  return () => {
    const { tenants } = speicher.load();
    tenants.splice(tenants.indexOf(kaputt), 1);
  };
}
