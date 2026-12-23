import assert from "node:assert/strict";
import { test } from "node:test";

import { auftrag, mandant, nummer, speicher, sperren, statusIn } from "./nummern-speicher-hilfen.js";

const ANLEGEN = { ereignis: "INSERT" };

function imSpeicher(liste, tenantId) {
  const zeilen = speicher.load()[liste];
  return zeilen
    .filter((zeile) => zeile.tenantId === tenantId)
    .map((zeile) => zeile.id)
    .sort();
}

test("K5: ausserhalb der Anlage-Eingaenge bleibt die gescheiterte neue Zeile im Speicherstand, wird nicht nachgeschrieben, erst das Speichern schreibt sie", async (t) => {
  const tenantId = "t_k5_bleibt";
  await mandant(tenantId);
  speicher.load().numbers.push(nummer(tenantId, "num_k5_bleibt"));
  speicher.load().provisioningJobs.push(auftrag(tenantId, "job_k5_bleibt", "num_k5_bleibt"));
  const aufheben = await sperren("k5_bleibt_gesperrt", `NEW.tenant_id = '${tenantId}'`, ANLEGEN);

  await assert.rejects(speicher.nummernSichern(tenantId), { message: "k5_bleibt_gesperrt" });
  await aufheben();
  const takt = await speicher.starteInstanzTakt();
  t.after(async () => {
    await takt.stoppen();
    await takt.abmelden();
  });
  await takt.nachschreiben();

  assert.deepEqual(imSpeicher("numbers", tenantId), ["num_k5_bleibt"]);
  assert.deepEqual(imSpeicher("provisioningJobs", tenantId), ["job_k5_bleibt"]);
  assert.deepEqual(await statusIn(tenantId), []);
  assert.deepEqual(await statusIn(tenantId, "provisioning_job"), []);

  speicher.save();
  await speicher.drainFlushes();
  assert.deepEqual(await statusIn(tenantId), [["num_k5_bleibt", "provisioning"]]);
  assert.deepEqual(await statusIn(tenantId, "provisioning_job"), [["job_k5_bleibt", "queued"]]);
});
