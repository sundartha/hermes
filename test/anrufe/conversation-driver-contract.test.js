import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { ladeSprachdienste } from "../../src/elevenlabs/registry.ts";
import {
  baseStartParams,
  concurrentConsultAnswersMatchByRequestIdCase,
  consultAnswerArrivesCase,
  consultRejectedIsValidOutcomeCase,
  consultRequestCarriesTranscriptCase,
  consultTimeoutIsValidOutcomeCase,
  endConcurrentCallsAreSafeCase,
  endIsIdempotentCase,
  endResolvesOpenConsultCase,
  endsWithoutHeartbeatCase,
  makeCallbackSpy,
  MOCK_OBJECTIVE,
  neverConnectedIsDistinctSignalCase,
  outcomeClosesConversationCase,
  sequentialConsultAnswersAreCorrectlyPairedCase,
  silentIndistinguishableFromConductedCase,
  startFailsCleanlyCase,
  startSucceedsCase,
} from "../conversation-driver-contract.js";
import { makeMockConversationDriver } from "../fixtures/mock-conversation-driver.js";
import { warteBis } from "../pg-helpers.js";

const { summarizeCall } = await ladeSprachdienste();

const ZEITGRENZE_MS = 120_000;

test("Vertrag: startConversation liefert bei Erfolg ok:true", () =>
  startSucceedsCase(makeMockConversationDriver));
test("Vertrag: startConversation scheitert sauber - ok:false mit einem Grund", () =>
  startFailsCleanlyCase(makeMockConversationDriver));
test("Vertrag: ein stummer Start ist am Ergebnis allein nicht von einem gefuehrten Gespraech zu unterscheiden", { timeout: ZEITGRENZE_MS }, (t) =>
  silentIndistinguishableFromConductedCase(makeMockConversationDriver, t));
test("Vertrag: endConversation ist idempotent - ein zweiter, nacheinander gestellter Aufruf ist kein Fehler", () =>
  endIsIdempotentCase(makeMockConversationDriver));
test("Vertrag: gleichzeitige endConversation-Aufrufe auf demselben Anruf sind sicher (Ueberschneidung, s. EndConversationParams)", () =>
  endConcurrentCallsAreSafeCase(makeMockConversationDriver));
test("Vertrag: eine Rueckfrage haelt offen, und die Antwort kommt im Gespraech an", { timeout: ZEITGRENZE_MS }, (t) =>
  consultAnswerArrivesCase(makeMockConversationDriver, t));
test("Vertrag: eine unbeantwortete Rueckfrage (Zeitablauf) ist ein gueltiger Ausgang, kein Absturz", { timeout: ZEITGRENZE_MS }, (t) =>
  consultTimeoutIsValidOutcomeCase(makeMockConversationDriver, t));
test("Vertrag: eine vom Gate/der Sanitisierung abgelehnte Rueckfrage ist ein EIGENER Ausgang, kein Zeitablauf (Befund 5, G26)", { timeout: ZEITGRENZE_MS }, (t) =>
  consultRejectedIsValidOutcomeCase(makeMockConversationDriver, t));
test("Vertrag: zwei NACHEINANDER gestellte Rueckfragen tragen unterscheidbare Kennungen, keine ueberschreibt die andere", { timeout: ZEITGRENZE_MS }, (t) =>
  sequentialConsultAnswersAreCorrectlyPairedCase(makeMockConversationDriver, t));
test("Vertrag: zwei GLEICHZEITIG offene, AUSSER DER REIHE beantwortete Rueckfragen werden ueber requestId zugeordnet, nicht ueber Ankunftsreihenfolge (Befund 1, Blocker)", { timeout: ZEITGRENZE_MS }, (t) =>
  concurrentConsultAnswersMatchByRequestIdCase(makeMockConversationDriver, t));
test("Vertrag: die Rueckfrage-Anfrage liefert den bisherigen Gespraechsverlauf mit (Befund 4, Blocker)", { timeout: ZEITGRENZE_MS }, (t) =>
  consultRequestCarriesTranscriptCase(makeMockConversationDriver, t));
test("Vertrag: 'nie verbunden' ist ein eigenes Signal, getrennt von einem gefuehrten, aber ergebnislosen Gespraech (Befund 2, Blocker)", { timeout: ZEITGRENZE_MS }, (t) =>
  neverConnectedIsDistinctSignalCase(makeMockConversationDriver, t));
test("Vertrag: endConversation schliesst eine offen haengende Rueckfrage als unbeantwortet ab, mit erkennbarem Grund (Befund 3, Blocker)", { timeout: ZEITGRENZE_MS }, (t) =>
  endResolvesOpenConsultCase(makeMockConversationDriver, t));
test("Vertrag: ein geliefertes Ergebnis schliesst das Gespraech ab", { timeout: ZEITGRENZE_MS }, (t) =>
  outcomeClosesConversationCase(makeMockConversationDriver, t));
test("Vertrag: verstummt das Laufwerk, beendet Hermes selbst mit Grund - der Port hat dafuer bewusst keine Lebenszeichen-Methode", () =>
  endsWithoutHeartbeatCase(makeMockConversationDriver));

test("Vertrag: die Anbieter-Zusammenfassung aus onOutcomeDelivered ersetzt unsere eigene summarizeCall nicht", { timeout: ZEITGRENZE_MS }, async (t) => {
  assert.equal(typeof summarizeCall, "function", "summarizeCall bleibt bestehen und aufrufbar");

  const callId = "cdc-summary-pin";
  const ergebnisse = new EventEmitter();
  const spy = makeCallbackSpy({ onOutcomeDelivered: () => ergebnisse.emit("aenderung", "ergebnis") });
  const driver = makeMockConversationDriver({ callbacks: spy.callbacks });
  await driver.startConversation(baseStartParams(callId, MOCK_OBJECTIVE.OUTCOME));
  await warteBis(t, { quellen: [ergebnisse] }, () => spy.outcomes.length > 0);

  const outcome = spy.outcomes[0];
  assert.equal(typeof outcome.summary, "string", "die Anbieter-Zusammenfassung ist reiner Text");
  assert.notEqual(
    outcome.summary,
    summarizeCall,
    "Text und Funktion sind zwei getrennte Werte - der Port liefert niemals unsere Funktion zurueck",
  );
});
