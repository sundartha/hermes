import assert from "node:assert/strict";
import { test } from "node:test";

import { auftrag, geschriebeneNummern, mandant, nummer, speicher, sperren, statusIn } from "./nummern-speicher-hilfen.js";

const ZURUECKGENOMMEN = "[pg] gezieltes Schreiben der Nummern: Neuanlage zurueckgenommen";
const ANLEGEN = { ereignis: "INSERT" };
const ANGEFRAGT_AM = "2026-11-30T10:00:00.000Z";

const { nummernkauf } = speicher.speicherBereiche(speicher);

function anlage(tenantId, numberId) {
  return nummernkauf.legeAuftragAn({
    tenantId,
    numberId,
    idempotencyKey: `provision_${numberId}`,
    number: speicher.load().numbers.find((zeile) => zeile.id === numberId),
    jetztIso: ANGEFRAGT_AM,
  });
}

function imSpeicher(liste, tenantId) {
  const zeilen = speicher.load()[liste];
  return zeilen
    .filter((zeile) => zeile.tenantId === tenantId)
    .map((zeile) => zeile.id)
    .sort();
}

test("K5: die gescheiterte Neuanlage verschwindet mit ihrem Auftrag aus dem Speicherstand und wird nie nachgeholt, bestehende und fremde Zeilen bleiben", async () => {
  const tenantId = "t_k5_zurueck";
  const fremd = "t_k5_fremd";
  const [bestehende] = await geschriebeneNummern(tenantId, "num_k5_bestehend");
  await mandant(fremd);
  const zustand = speicher.load();
  Object.assign(bestehende, { status: "provisioning" });
  zustand.numbers.push(nummer(tenantId, "num_k5_neu"), nummer(fremd, "num_k5_fremd"));
  zustand.provisioningJobs.push(
    auftrag(tenantId, "job_k5_neu", "num_k5_neu"),
    auftrag(fremd, "job_k5_fremd", "num_k5_fremd"),
  );
  const anlageFrei = await sperren("k5_neu_gesperrt", "NEW.id = 'num_k5_neu'", ANLEGEN);
  const aenderungFrei = await sperren("k5_aenderung_gesperrt", "NEW.id = 'num_k5_bestehend'");

  await assert.rejects(anlage(tenantId, "num_k5_neu"), { message: "k5_aenderung_gesperrt" });

  assert.deepEqual(imSpeicher("numbers", tenantId), ["num_k5_bestehend"]);
  assert.deepEqual(imSpeicher("provisioningJobs", tenantId), []);
  assert.deepEqual(imSpeicher("numbers", fremd), ["num_k5_fremd"]);
  assert.deepEqual(imSpeicher("provisioningJobs", fremd), ["job_k5_fremd"]);

  await anlageFrei();
  await aenderungFrei();
  speicher.save();
  await speicher.drainFlushes();
  await speicher.nummernSichern(tenantId);
  assert.deepEqual(await statusIn(tenantId), [["num_k5_bestehend", "provisioning"]]);
  assert.deepEqual(await statusIn(tenantId, "provisioning_job"), []);
  assert.deepEqual(await statusIn(fremd), [["num_k5_fremd", "requested"]]);
  assert.deepEqual(await statusIn(fremd, "provisioning_job"), [["job_k5_fremd", "queued"]]);
});

test("K5: bei teilweiser Ablehnung bleibt die geschriebene Zeile, nur die abgelehnte wird zurueckgenommen", async () => {
  const tenantId = "t_k5_teil";
  await mandant(tenantId);
  speicher.load().numbers.push(nummer(tenantId, "num_k5_geschrieben"), nummer(tenantId, "num_k5_abgelehnt"));
  const aufheben = await sperren("k5_teil_gesperrt", "NEW.id = 'num_k5_abgelehnt'", ANLEGEN);

  await assert.rejects(anlage(tenantId, "num_k5_abgelehnt"), { message: "k5_teil_gesperrt" });
  await aufheben();

  assert.deepEqual(imSpeicher("numbers", tenantId), ["num_k5_geschrieben"]);
});

test("K5: eine erst nach dem Aufruf angelegte Zeile gehoert nicht zur gescheiterten Neuanlage und bleibt", async () => {
  const tenantId = "t_k5_spaeter";
  await mandant(tenantId);
  speicher.load().numbers.push(nummer(tenantId, "num_k5_frueh"));
  const aufheben = await sperren("k5_spaeter_gesperrt", `NEW.tenant_id = '${tenantId}'`, ANLEGEN);

  const lauf = anlage(tenantId, "num_k5_frueh");
  speicher.load().numbers.push(nummer(tenantId, "num_k5_spaet"));
  await assert.rejects(lauf, { message: "k5_spaeter_gesperrt" });
  await aufheben();

  assert.deepEqual(imSpeicher("numbers", tenantId), ["num_k5_spaet"]);
});

test("K5: ein wartender zweiter Aufruf zur selben Neuanlage meldet keinen Erfolg, ein spaeterer Aufruf gelingt wieder", async () => {
  const tenantId = "t_k5_doppelt";
  await mandant(tenantId);
  speicher.load().numbers.push(nummer(tenantId, "num_k5_doppelt"));
  const aufheben = await sperren("k5_doppelt_gesperrt", `NEW.tenant_id = '${tenantId}'`, ANLEGEN);

  const erster = anlage(tenantId, "num_k5_doppelt");
  const zweiter = anlage(tenantId, "num_k5_doppelt");
  await Promise.all([
    assert.rejects(erster, { message: "k5_doppelt_gesperrt" }),
    assert.rejects(zweiter, { message: ZURUECKGENOMMEN }),
  ]);
  await aufheben();

  speicher.load().numbers.push(nummer(tenantId, "num_k5_danach"));
  await anlage(tenantId, "num_k5_danach");
  assert.deepEqual(await statusIn(tenantId), [["num_k5_danach", "requested"]]);
});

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
  assert.deepEqual(await statusIn(tenantId), [["num_k5_bleibt", "requested"]]);
  assert.deepEqual(await statusIn(tenantId, "provisioning_job"), [["job_k5_bleibt", "queued"]]);
});

test("K5: ein schon geschriebener Auftrag desselben Mandanten bleibt bei der Ruecknahme im Speicherstand und in der Datenbank", async () => {
  const tenantId = "t_k5_auftrag_bleibt";
  const [bestehende] = await geschriebeneNummern(tenantId, "num_k5_alt");
  const alterAuftrag = auftrag(tenantId, "job_k5_alt", "num_k5_alt");
  speicher.load().provisioningJobs.push(alterAuftrag);
  await speicher.nummernSichern(tenantId);
  speicher.load().numbers.push(nummer(tenantId, "num_k5_neu_a"));
  speicher.load().provisioningJobs.push(auftrag(tenantId, "job_k5_neu_a", "num_k5_neu_a"));
  const aufheben = await sperren("k5_auftrag_gesperrt", "NEW.id = 'num_k5_neu_a'", ANLEGEN);

  await assert.rejects(speicher.nummernSichern(tenantId, { neuanlageZuruecknehmen: true }), {
    message: "k5_auftrag_gesperrt",
  });
  await aufheben();

  assert.deepEqual(imSpeicher("numbers", tenantId), [bestehende.id]);
  assert.deepEqual(imSpeicher("provisioningJobs", tenantId), ["job_k5_alt"]);
  assert.equal(speicher.load().provisioningJobs.includes(alterAuftrag), true);
  assert.deepEqual(await statusIn(tenantId, "provisioning_job"), [["job_k5_alt", "queued"]]);
});
