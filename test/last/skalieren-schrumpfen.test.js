import assert from "node:assert/strict";
import { test } from "node:test";

import { gleichzeitigeKunden, gruendeDesSchrumpfens } from "../../scripts/last/skalieren.mjs";

const EINER_WARTET = Object.freeze([{ von: 90_000, bis: 110_000 }]);
const DRITTER_UM_100_S = Object.freeze({ instanz: "srv-staging-3", um: 100_000 });
const OHNE_WARTENDEN = /^Beim Beenden keines Servers wartete ein Anruf/;

for (const [elevenLabs, telnyx, kunden] of [
  [[62, 2], [100, 10], 68],
  [[20, 2], [100, 10], 26],
  [[62, 2], [40, 10], 38],
]) {
  test(`Schrumpfen: mit ${elevenLabs.join(" − ")} Leitungen bei ElevenLabs und ${telnyx.join(" − ")} bei Telnyx rufen ${kunden} Kunden gleichzeitig an, acht mehr als Leitungen frei sind`, () => {
    const grenzwerte = { ELEVENLABS_PLAETZE: elevenLabs[0], ELEVENLABS_PLAETZE_RESERVE: elevenLabs[1], TELNYX_PLAETZE: telnyx[0], TELNYX_PLAETZE_RESERVE: telnyx[1] };
    assert.equal(gleichzeitigeKunden(grenzwerte), kunden);
  });
}

for (const [fall, abweichend] of [
  ["der dritte Server endet, während ein Anruf wartet", {}],
  ["von zwei beendeten Servern endet nur einer, während ein Anruf wartet", { server: [4, 3, 2], beendet: [{ instanz: "srv-staging-4", um: 50_000 }, DRITTER_UM_100_S] }],
]) {
  test(`Schrumpfen: ${fall}, und am Ende laufen zwei: Es spricht nichts gegen einen grünen Lauf`, () => {
    assert.deepEqual(gruendeDesSchrumpfens({ server: [3, 2], serverCpuProzent: 45, beendet: [DRITTER_UM_100_S], wartende: EINER_WARTET, ...abweichend }), []);
  });
}

for (const [fall, abweichend, muster] of [
  ["am Ende laufen noch drei Server", { server: [4, 3], serverCpuProzent: 63 }, /^Staging ist nicht auf zwei Server zurückgegangen, es laufen noch 3\b.*\b63 %/],
  ["am Ende laufen noch drei Server, und ihre CPU ist nicht gemessen", { server: [4, 3], serverCpuProzent: undefined }, /es laufen noch 3\b.*CPU.*nicht gemessen/],
  ["der letzte Anruf bekam seine Leitung kurz vor dem Beenden", { wartende: [{ von: 80_000, bis: 99_999 }] }, OHNE_WARTENDEN],
  ["der erste Anruf wartete erst kurz nach dem Beenden", { wartende: [{ von: 100_001, bis: 120_000 }] }, OHNE_WARTENDEN],
  ["es wartete nie ein Anruf", { wartende: [] }, OHNE_WARTENDEN],
  ["es wurde kein Server beendet", { server: [2], beendet: [] }, OHNE_WARTENDEN],
  ["zu einem von zwei Servern fehlt der Zeitpunkt des Beendens", { server: [4, 2], beendet: [DRITTER_UM_100_S, { instanz: "srv-staging-4", um: undefined }] }, /Zeitpunkt des Beendens fehlt.*srv-staging-4/],
]) {
  test(`Schrumpfen: ${fall}: Der Lauf ist nur aus diesem Grund rot`, () => {
    const gruende = gruendeDesSchrumpfens({ server: [3, 2], serverCpuProzent: 45, beendet: [DRITTER_UM_100_S], wartende: EINER_WARTET, ...abweichend });
    assert.equal(gruende.length, 1, `genau ein Grund, genannt sind: ${gruende.join(" | ")}`);
    assert.match(gruende[0], muster);
  });
}
