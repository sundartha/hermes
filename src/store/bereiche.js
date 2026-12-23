import { NUMBER_STATUS } from "../begriffe/nummern.ts";
import { BOOTSTRAP_TENANT_ID } from "../begriffe/mandant.ts";
import { hatKaufbareVorwahl } from "../begriffe/rufnummern.ts";
import { activeNumberFor, numberStatusFor } from "./views.ts";
import * as ausfall from "./zustand/ausfall.ts";
import { expireOrphanedConsults } from "./state-ops.js";
import { bestandsKundennummern } from "./zustand/mandant.ts";
import { resolveProfileFrom } from "../begriffe/profil.ts";
import {
  allTenantIds,
  tenantsForPaymentMethodTypeReconcile,
} from "./zustand/listen.js";
import { kontextAusKunde, identitaetSetzenFallsLeerVon } from "./kunde-sql.ts";
import {
  aktiveKundenOhneNummer,
  kaufVermerkSetzen,
  mandantenMitHaengenderNummer,
  nummerntauschKandidaten,
  unbindOwnPlatformBindings,
} from "./zustand/nummern.ts";
import { SKIP_VERMERK_SCHLUESSEL, GLOBAL_CAP_REASON } from "../begriffe/nummern-vergabe.ts";
import { loescheWecker, stelleWecker } from "../utils/zeitquelle.ts";

const TRANSKRIPT_FRIST_MS = 500;

async function transkriptMitFrist(callId, ergebnis) {
  const schreiben = Promise.resolve(ergebnis);
  let zeitgeber;
  let abgelaufen = false;
  schreiben.catch((fehler) => {
    if (abgelaufen) {
      console.error(`[transkript] schreiben nach der Frist fehlgeschlagen call=${callId}: ${fehler?.message ?? fehler}`);
    }
  });
  const ablauf = new Promise((aufgeloest) => {
    zeitgeber = stelleWecker(() => {
      abgelaufen = true;
      console.warn("[transkript] schreiben ueber die Frist, Antwort geht ohne Bestaetigung weiter");
      aufgeloest(undefined);
    }, TRANSKRIPT_FRIST_MS);
  });
  try {
    return await Promise.race([schreiben, ablauf]);
  } finally {
    loescheWecker(zeitgeber);
  }
}

function mandantProfilBereich(speicher) {
  return {
    tenantGeo: async (tenantId) => ({ country: (await speicher.kunde(tenantId)).country }),
    identitaetSetzen: async (tenantId, identitaet) => identitaetSetzenFallsLeerVon(speicher.load(), tenantId, identitaet),
  };
}

function ausfallBereich(speicher) {
  const ueberSql = (name) => async (...eingabe) => {
    const sql = speicher.ausfallSql?.();
    if (!sql?.[name]) throw new Error(`Ausfall-Marken brauchen die Datenbank: ${name} ohne ausfallSql`);
    return sql[name](...eingabe);
  };
  const mitAnrufen = (name) => async (...eingabe) => {
    const sql = speicher.ausfallSql?.();
    if (!sql?.[name]) throw new Error(`Ausfall-Marken brauchen die Datenbank: ${name} ohne ausfallSql`);
    const calls = await anrufeFuerBericht(speicher);
    return name === "urteilClaimen" ? sql[name](eingabe[0], calls) : sql[name](calls);
  };
  return {
    sendeplatzReserviert: ueberSql("sendeplatzReserviert"),
    sendeplatzReservieren: ueberSql("sendeplatzReservieren"),
    urteilClaimen: mitAnrufen("urteilClaimen"),
    alarmVersendet: ueberSql("alarmVersendet"),
    notizClaimen: ueberSql("notizClaimen"),
    markerSchliessen: ueberSql("markerSchliessen"),
    holdEskalationClaimen: ueberSql("holdEskalationClaimen"),
    selbsttestClaimen: ueberSql("selbsttestClaimen"),
    beanspruchMarker: ueberSql("beanspruchMarker"),
    offeneMarkerSchliessen: ueberSql("offeneMarkerSchliessen"),
    offenerMarker: ueberSql("offenerMarker"),
    offeneAusfallZustand: mitAnrufen("offeneAusfallZustand"),
    offeneMarkerListe: ueberSql("offeneMarkerListe"),
    holdKandidaten: async (eingabe) =>
      ausfall.holdKandidaten(
        {
          ...speicher.load(),
          tenants: await speicher.mandantenSperren(),
          numbers: await speicher.alleNummern({ status: NUMBER_STATUS.ACTIVE }),
        },
        eingabe,
      ),
  };
}

function abgleichBereich(speicher) {
  return {
    zahlartTypKandidaten: async () => tenantsForPaymentMethodTypeReconcile(speicher.load()),
    bestandsKundennummern: async () => bestandsKundennummern({ tenants: await speicher.mandantenSperren() }),
  };
}

function kostenbelegeBereich(speicher) {
  return {
    callCostEvidence: async (callId) => speicher.callCostEvidence(callId),
    recordCallCostEvidence: async (eintrag) => speicher.recordCallCostEvidence(eintrag),
  };
}

async function anrufeFuerBericht(speicher) {
  if (!speicher.exportTenantDataGelesen) return speicher.load().calls;
  return (await speicher.exportTenantDataGelesen(null, { bericht: true })).calls;
}

async function kandidatenGebunden(speicher, istKandidat) {
  const kandidaten = (await anrufeFuerBericht(speicher)).filter(istKandidat);
  if (!speicher.leseCall) return kandidaten;
  const gebunden = [];
  for (const kandidat of kandidaten) {
    const call = await speicher.leseCall(kandidat.id);
    if (call) gebunden.push(call);
  }
  return gebunden;
}

function kostenkorrekturBereich(speicher) {
  return {
    sweepKandidaten: (istKandidat) => kandidatenGebunden(speicher, istKandidat),
  };
}

function kuendigungBereich(speicher) {
  return {
    cancellationMailPending: async (tenantId) => speicher.cancellationMailPending(tenantId),
    setCancellationMailPending: async (tenantId, patch) =>
      speicher.setCancellationMailPending(tenantId, patch),
    tenantsPendingCancellationMail: async () => speicher.tenantsPendingCancellationMail(),
    setTenantSubscription: async (tenantId, patch) =>
      speicher.setTenantSubscription(tenantId, patch),
  };
}

export function gleicheAn(liste, neu, alsGelesen) {
  const vorhanden = liste.find((eintrag) => eintrag.id === neu.id);
  if (vorhanden) return alsGelesen(vorhanden, neu);
  liste.push(neu);
  alsGelesen(neu);
}

export function gleicheNummerAn(speicher, nummer) {
  if (!nummer) return;
  const zustand = speicher.load();
  if (!zustand.tenants.some(({ id }) => id === nummer.tenantId)) return;
  gleicheAn(zustand.numbers, nummer, (...zeilen) => speicher.nummerAlsGelesen(...zeilen));
}

async function ladeFremdeOffeneAuftraege(speicher, sql, eigene) {
  const kandidaten = [];
  for (const { job, nummer, instanz } of await sql.offene()) {
    if (instanz === eigene || !(await speicher.ensureTenant(job.tenantId))) continue;
    kandidaten.push({ job, nummer, instanz });
  }
  return { tenants: speicher.load().tenants, kandidaten };
}

async function uebernimmAuftrag(speicher, sql, eingabe) {
  const gefunden = await sql.auftragUebernommen(eingabe);
  if (!gefunden) return false;
  const zustand = speicher.load();
  if (gefunden.nummer) gleicheAn(zustand.numbers, gefunden.nummer, (...zeilen) => speicher.nummerAlsGelesen(...zeilen));
  gleicheAn(zustand.provisioningJobs, gefunden.job, (...zeilen) => speicher.auftragAlsGelesen(...zeilen));
  return true;
}

async function mandantDerNummer(speicher, numberId) {
  return (await speicher.alleNummern()).find((nummer) => nummer.id === numberId)?.tenantId ?? null;
}

async function kaufstand(speicher, { numberId, tenantId, idempotencyKey }) {
  const mandant = tenantId ?? (await mandantDerNummer(speicher, numberId));
  if (!mandant) return { number: null, job: null };
  if (!(await speicher.ensureTenant(mandant))) throw new Error(`Kaufstand nicht lesbar: tenant=${mandant}`);
  const bild = await speicher.nummernbildVon(mandant);
  const number = bild.numbers.find((nummer) => nummer.id === numberId) ?? null;
  const job = bild.provisioningJobs.find((auftrag) => auftrag.idempotencyKey === idempotencyKey) ?? null;
  const zustand = speicher.load();
  if (number) gleicheAn(zustand.numbers, number, (...zeilen) => speicher.nummerAlsGelesen(...zeilen));
  if (job) gleicheAn(zustand.provisioningJobs, job, (...zeilen) => speicher.auftragAlsGelesen(...zeilen));
  return { number, job };
}

async function angeglichen(speicher, schreiben) {
  const nummer = await schreiben;
  gleicheNummerAn(speicher, nummer);
  return nummer;
}

const kaufSchritt = (speicher, name, eingabe) => angeglichen(speicher, speicher.nummernkaufSql()[name](eingabe));
const registrierungEintragen = (speicher, eingabe) => angeglichen(speicher, speicher.nummernSql().registrierungEintragen(eingabe));
const trunkBelegSetzen = (speicher, eingabe) => angeglichen(speicher, speicher.nummernSql().trunkBelegSetzen(eingabe));

async function kaufbild(speicher, tenantId) {
  if (!speicher.nummernSql?.()) throw new Error(`Kaufstand nicht lesbar: tenant=${tenantId}`);
  const { felder } = await speicher.mandantSperreGelesen(tenantId);
  if (!felder || !(await speicher.ensureTenant(tenantId))) throw new Error(`Kaufstand nicht lesbar: tenant=${tenantId}`);
  const bild = await speicher.nummernbildVon(tenantId);
  const eigene = speicher.load().tenants.filter(({ id }) => id === tenantId);
  return { ...bild, tenants: eigene.map((tenant) => ({ ...tenant, ...felder })) };
}

async function legeNummerAn(speicher, eingabe) {
  const gebucht = await speicher.nummernSql().nummerAnlegen(eingabe);
  if (gebucht.grund === "plattform") vermerkeKauf(speicher, eingabe.tenantId, GLOBAL_CAP_REASON);
  if (!gebucht.ok) return gebucht;
  vermerkeKauf(speicher, eingabe.tenantId, null);
  gleicheBuchungAn(speicher, eingabe, gebucht);
  return gebucht;
}

function gleicheBuchungAn(speicher, { tenantId, number }, { ok, kunde }) {
  if (kunde) speicher.kundeAlsGeschrieben(tenantId, kunde);
  if (!ok) return;
  gleicheNummerAn(speicher, number);
}

async function meldeKundenAn(speicher, eingabe) {
  const gebucht = await speicher.nummernSql().anmeldungEintragen(eingabe);
  if (!gebucht.festhalten) return gebucht;
  const inKopie = speicher.load().tenants.some(({ id }) => id === eingabe.tenantId);
  if (inKopie || (await speicher.ensureTenant(eingabe.tenantId))) gleicheBuchungAn(speicher, eingabe, gebucht);
  return gebucht;
}

async function legeAuftragAn(speicher, eingabe) {
  if (!speicher.nummernSql?.() || !(await speicher.ensureTenant(eingabe.tenantId)))
    throw new Error(`Auftrag nicht anlegbar: tenant=${eingabe.tenantId}`);
  const job = await speicher.nummernSql().auftragAnlegen(eingabe);
  gleicheAn(speicher.load().provisioningJobs, job, (...zeilen) => speicher.auftragAlsGelesen(...zeilen));
  return job;
}

function vermerkeKauf(speicher, tenantId, grund) {
  kaufVermerkSetzen(speicher.load(), tenantId, grund);
  speicher.stammdatenSchreiben(tenantId, SKIP_VERMERK_SCHLUESSEL);
}

async function auftragMarkieren(speicher, eingabe) {
  const job = await speicher.nummernSql().auftragMarkieren(eingabe);
  if (job) gleicheAn(speicher.load().provisioningJobs, job, (...zeilen) => speicher.auftragAlsGelesen(...zeilen));
}

async function nummerntauschKandidatenGelesen(speicher) {
  const aktive = (await speicher.alleNummern({ status: NUMBER_STATUS.ACTIVE })).filter(
    ({ e164, tenantId }) => !hatKaufbareVorwahl(e164) && tenantId !== BOOTSTRAP_TENANT_ID,
  );
  const bilder = [];
  for (const tenantId of new Set(aktive.map((nummer) => nummer.tenantId))) bilder.push(await kaufbild(speicher, tenantId));
  await speicher.plattformBindungenNachladen?.();
  const zustand = {
    numbers: bilder.flatMap((bild) => bild.numbers),
    provisioningJobs: bilder.flatMap((bild) => bild.provisioningJobs),
    tenants: bilder.flatMap((bild) => bild.tenants),
    platformNumberUse: speicher.load().platformNumberUse,
  };
  return nummerntauschKandidaten(zustand);
}

function nummernBereich(speicher) {
  return {
    nummerntauschKandidaten: async () => nummerntauschKandidatenGelesen(speicher),
    ersatzAnfordern: async (eingabe) => speicher.ersatzAnfordern(eingabe),
    registrierungAnhaengen: async (numberId, phoneNumberId) =>
      speicher.registrierungAnhaengen(numberId, phoneNumberId),
    aktiveNummerVon: async (tenantId) => speicher.aktiveNummerVon(tenantId),
    nummernsicht: async (tenantId) => {
      const bild = await speicher.nummernbildVon(tenantId);
      const zustand = { ...bild, tenants: speicher.load().tenants };
      return { number: activeNumberFor(zustand, tenantId), numberStatus: numberStatusFor(zustand, tenantId) };
    },
    aktiveNummern: async () => speicher.alleNummern({ status: NUMBER_STATUS.ACTIVE }),
    registrierungEintragen: async (eingabe) => registrierungEintragen(speicher, eingabe),
    freigabeBild: async (tenantId) => {
      await speicher.plattformBindungenNachladen?.();
      const zustand = speicher.load();
      return {
        ...(await speicher.nummernbildVon(tenantId)),
        tenants: zustand.tenants,
        platformNumberUse: zustand.platformNumberUse,
        calls: speicher.bewachteAnrufe?.() ?? zustand.calls,
      };
    },
    nummerBelegt: async (e164) => {
      if (!speicher.numberHasActiveCall) return true;
      return speicher.numberHasActiveCall(e164).then(
        (belegt) => belegt !== false,
        () => true,
      );
    },
    nummerFreigeben: async (nummer) => {
      const sql = speicher.nummernSql?.();
      if (!sql) throw new Error("Freigabe braucht die Datenbank: nummernSql fehlt");
      return speicher.withStoreLock(async () => {
        await speicher.plattformBindungenNachladen?.();
        const zustand = speicher.load();
        unbindOwnPlatformBindings(zustand, nummer);
        await speicher.plattformBindungenSchreiben?.();
        const zeile = await sql.nummerFreigeben({ tenantId: nummer.tenantId, numberId: nummer.id });
        if (zeile) gleicheAn(zustand.numbers, zeile, (...zeilen) => speicher.nummerAlsGelesen(...zeilen));
        return zeile;
      });
    },
    trunkBelegSetzen: async (eingabe) => trunkBelegSetzen(speicher, eingabe),
    trunkBelegLoeschen: async (eingabe) => gleicheNummerAn(speicher, await speicher.nummernSql().trunkBelegLoeschen(eingabe)),
  };
}

function nummernkaufBereich(speicher) {
  return {
    ensureTenant: async (tenantId) => speicher.ensureTenant(tenantId),
    kaufstand: async (eingabe) => kaufstand(speicher, eingabe),
    auftragMarkieren: async (eingabe) => auftragMarkieren(speicher, eingabe),
    kaufBeanspruchen: async (eingabe) => speicher.nummernkaufSql().beanspruchen(eingabe),
    kaufFreigeben: async (eingabe) => speicher.nummernkaufSql().freigeben(eingabe),
    preisMerken: async (eingabe) => kaufSchritt(speicher, "preisMerken", eingabe),
    nummerAktivieren: async (eingabe) => kaufSchritt(speicher, "nummerAktivieren", eingabe),
    nummerScheitern: async (eingabe) => kaufSchritt(speicher, "nummerScheitern", eingabe),
    registrierungEintragen: async (eingabe) => registrierungEintragen(speicher, eingabe),
    trunkBelegSetzen: async (eingabe) => trunkBelegSetzen(speicher, eingabe),
    alleMandantenIds: async () => allTenantIds(speicher.load()),
    mandantenMitHaengenderNummer: async () => mandantenMitHaengenderNummer({ tenants: await speicher.mandantenSperren(), numbers: await speicher.alleNummern() }),
    aktiveKundenOhneNummer: async () => aktiveKundenOhneNummer({ tenants: await speicher.mandantenSperren(), numbers: await speicher.alleNummern() }),
    bekannteNummern: async () => speicher.nummernSql?.()?.bekannte() ?? null,
    kaufbild: async (tenantId) => kaufbild(speicher, tenantId),
    nummernbild: async (tenantId) => speicher.nummernbildVon(tenantId),
    legeNummerAn: async (eingabe) => legeNummerAn(speicher, eingabe),
    meldeKundenAn: async (eingabe) => meldeKundenAn(speicher, eingabe),
    vermerkeKauf: async (tenantId, grund) => vermerkeKauf(speicher, tenantId, grund),
    legeAuftragAn: async (eingabe) => legeAuftragAn(speicher, eingabe),
    ladeFremdeOffeneAuftraege: async (eigene) => ladeFremdeOffeneAuftraege(speicher, speicher.nummernSql(), eigene),
    uebernimmAuftrag: async (eingabe) => uebernimmAuftrag(speicher, speicher.nummernSql(), eingabe),
  };
}

function auszugFuerZustandVon(speicher) {
  return async (tenantId, limit) => {
    const auszug = speicher.exportTenantDataGelesen
      ? await speicher.exportTenantDataGelesen(tenantId, { anrufe: limit })
      : await speicher.exportTenantData(tenantId);
    return { ...auszug, calls: auszug.calls.slice(0, limit) };
  };
}

function anzahlAnrufeSeitVon(speicher) {
  return async (tenantId, seitIso) => speicher.zaehleAnrufeSeit(tenantId, seitIso);
}

async function nachAbgleich(speicher, filter, aufruf) {
  const treffer = aufruf();
  if (treffer || !speicher.newsletterAbgleichen) return treffer;
  await speicher.newsletterAbgleichen(filter);
  return aufruf();
}

async function verwaisteSchliessen(speicher, callId, eingabe) {
  if (speicher.expireOpenConsults) {
    await speicher.expireOpenConsults(callId, eingabe);
    return;
  }
  if (speicher.leseCall) await speicher.leseCall(callId);
  const { changed } = expireOrphanedConsults(speicher.load(), callId, eingabe);
  if (changed) speicher.save();
}

export function speicherBereiche(speicher) {
  return {
    einstellungen: {
      resolveProfile: async (tenantId) =>
        resolveProfileFrom(tenantId, (await speicher.kundeOderRueckfall(tenantId)).profile),
      setProfile: async (tenantId, tier) => speicher.setProfile(tenantId, tier),
      updateSettings: async (tenantId, patch) => speicher.updateSettings(tenantId, patch),
      recordCostProfile: async (callId, profil) => speicher.recordCostProfile(callId, profil),
    },
    newsletter: {
      tenantNewsletterConsent: async (tenantId) => {
        const kunde = await speicher.kunde(tenantId);
        return { consent: kunde.newsletterConsent === true, consentAt: kunde.newsletterConsentAt ?? null };
      },
      tenantNewsletterRecipients: async (tenantId) => speicher.tenantNewsletterRecipients(tenantId),
      confirmedNewsletterRecipients: async (tenantId) => speicher.confirmedNewsletterRecipients(tenantId),
      setNewsletterConsent: async (tenantId, consent) => speicher.setNewsletterConsent(tenantId, consent),
      removeNewsletterRecipient: async (tenantId, email) => nachAbgleich(speicher, { tenantId }, () => speicher.removeNewsletterRecipient(tenantId, email)),
      confirmNewsletterRecipientByToken: async (tokenHash, nowIso) => nachAbgleich(speicher, { tokenHash }, () => speicher.confirmNewsletterRecipientByToken(tokenHash, nowIso)),
      unsubscribeNewsletterRecipientByToken: async (token) => nachAbgleich(speicher, { unsubToken: token }, () => speicher.unsubscribeNewsletterRecipientByToken(token)),
    },
    rueckfrage: {
      ackConsult: async (callId, eingabe) => speicher.ackConsult(callId, eingabe),
      answerConsult: async (callId, eingabe) => speicher.answerConsult(callId, eingabe),
      emitConsult: async (callId, fragen) => speicher.emitConsult(callId, fragen),
      advanceInCallConsult: async (callId, eingabe) =>
        speicher.advanceInCallConsult(callId, eingabe),
      noteConsultPoll: async (callId) => speicher.noteConsultPoll(callId),
      markConsultAskDelivered: async (callId, eventId) =>
        speicher.markConsultAskDelivered(callId, eventId),
      takeLateOpeningAnswer: async (callId) => speicher.takeLateOpeningAnswer(callId),
      claimOpeningWait: async (callId) => speicher.claimOpeningWait(callId),
      pendingConsult: async (callId, nachEventId) => speicher.pendingConsult(callId, nachEventId),
      timeOutStagedConsult: async (callId, eingabe) =>
        speicher.timeOutStagedConsult(callId, eingabe),
    },
    rueckfrageAbschluss: {
      zustellzeitGelesen: async (...args) => speicher.zustellzeitGelesen?.(...args),
      zustellungSchreiben: async (...args) => speicher.zustellungSchreiben?.(...args),
      verwaisteSchliessen: (callId, eingabe) => verwaisteSchliessen(speicher, callId, eingabe),
    },
    recherche: {
      addLookupFacts: async (callId, fakten) => speicher.addLookupFacts(callId, fakten),
      finishCallLookup: async (callId, laufnummer, eingabe) =>
        speicher.finishCallLookup(callId, laufnummer, eingabe),
    },
    posteingang: {
      callActionItems: async (callId) => speicher.callActionItems(callId),
      addActionItem: async (callId, text, art) => speicher.addActionItem(callId, text, art),
      markInboxEntry: async (callId, qualifiziert) => speicher.markInboxEntry(callId, qualifiziert),
      takeInboxEntries: async (tenantId, optionen) => speicher.takeInboxEntries(tenantId, optionen),
    },
    anrufe: {
      addTranscript: async (callId, rolle, text) => transkriptMitFrist(callId, speicher.addTranscript(callId, rolle, text)),
      countNoSpeechTurn: async (callId) => speicher.countNoSpeechTurn(callId),
      clearNoSpeechStreak: async (callId) => speicher.clearNoSpeechStreak(callId),
      numberRecordByE164: async (e164) => speicher.numberRecordByE164(e164),
    },
    gespraech: {
      getCall: async (callId) => (speicher.leseCall ? speicher.leseCall(callId) : speicher.getCall(callId)),
      countCallerTurn: async (callId) => speicher.countCallerTurn(callId),
    },
    kostenbelege: kostenbelegeBereich(speicher),
    kostenkorrektur: kostenkorrekturBereich(speicher),
    tts: {
      platformTtsUsageView: async (nowIso) => speicher.platformTtsUsageView(nowIso),
    },
    mandant: {
      tenantContext: async (tenantId) => {
        const kunde = await speicher.kundeOderRueckfall(tenantId);
        return { ...kontextAusKunde(tenantId, kunde), profile: kunde.profile };
      },
      kunde: async (tenantId) => speicher.kunde(tenantId),
    },
    zustandAnrufe: { auszugFuerZustand: auszugFuerZustandVon(speicher), anzahlSeit: anzahlAnrufeSeitVon(speicher) },
    berichtAnrufe: { anrufeFuerBericht: () => anrufeFuerBericht(speicher) },
    mandantProfil: mandantProfilBereich(speicher),
    konto: {
      exportTenantDataGelesen: async (tenantId) => speicher.exportTenantDataGelesen(tenantId),
      tenantPrivateNumber: async (tenantId) => (await speicher.kunde(tenantId)).privateNumber,
      setPrivateNumber: async (tenantId, nummer) => speicher.setPrivateNumber(tenantId, nummer),
      tenantStripe: async (tenantId) => (await speicher.aboGelesen(tenantId)).stripe,
      tenantSubscription: async (tenantId) => (await speicher.aboGelesen(tenantId)).abo,
    },
    abgleich: abgleichBereich(speicher),
    kuendigung: kuendigungBereich(speicher),
    ausfall: ausfallBereich(speicher),
    nummern: nummernBereich(speicher),
    nummernkauf: nummernkaufBereich(speicher),
  };
}
