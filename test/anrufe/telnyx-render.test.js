import { test } from "node:test";
import assert from "node:assert/strict";
import { renderDirectives } from "../../src/telephony/adapters/telnyx/render.ts";
import { say, hangup, reject, VOICE_PROFILE } from "../../src/begriffe/directives.ts";

const XML = '<?xml version="1.0" encoding="UTF-8"?>';

test("Say + Hangup -> TeXML byte-identisch (Budget/EndCall)", () => {
  const out = renderDirectives([
    say("Das Demo-Budget ist aufgebraucht. Auf Wiederhören."),
    hangup(),
  ]);
  assert.equal(
    out,
    XML +
      "<Response>" +
      '<Say voice="Azure.de-DE-KatjaNeural" language="de-DE">Das Demo-Budget ist aufgebraucht. Auf Wiederhören.</Say>' +
      "<Hangup/></Response>",
  );
});

test("Bare Hangup -> TeXML byte-identisch (inaktiver/fehlender Call)", () => {
  assert.equal(renderDirectives([hangup()]), XML + "<Response><Hangup/></Response>");
});

test("Ein abgewiesener Anruf bekommt nur das Besetztzeichen", () => {
  assert.equal(renderDirectives([reject()]), XML + '<Response><Reject reason="busy"/></Response>');
});

test("Unbekanntes voiceProfile -> wirft (fail-closed, kein stiller Default-Voice)", () => {
  assert.throws(() => renderDirectives([say("x", "kein-profil")]), /unbekanntes voiceProfile/);
});

const FR = VOICE_PROFILE.FR_FEMALE_NEURAL;

test("FR: Say + Hangup -> TeXML mit Azure.fr-FR-DeniseNeural + fr-FR (Akzent erhalten)", () => {
  const out = renderDirectives([say("Le budget est épuisé. Au revoir.", FR), hangup()]);
  assert.equal(
    out,
    XML +
      "<Response>" +
      '<Say voice="Azure.fr-FR-DeniseNeural" language="fr-FR">Le budget est épuisé. Au revoir.</Say>' +
      "<Hangup/></Response>",
  );
});

const EN = VOICE_PROFILE.EN_FEMALE_NEURAL;

test("EN: Say + Hangup -> TeXML mit Azure.en-GB-SoniaNeural + en-GB", () => {
  const out = renderDirectives([say("The demo budget has been used up. Goodbye.", EN), hangup()]);
  assert.equal(
    out,
    XML +
      "<Response>" +
      '<Say voice="Azure.en-GB-SoniaNeural" language="en-GB">The demo budget has been used up. Goodbye.</Say>' +
      "<Hangup/></Response>",
  );
});

test("Sonderzeichen im gesprochenen Satz stehen maskiert in der Ansage, damit das TeXML gueltig bleibt", () => {
  assert.equal(
    renderDirectives([say(`Hallo & willkommen <bei> "Jonas", wie geht's?`)]),
    XML +
      '<Response><Say voice="Azure.de-DE-KatjaNeural" language="de-DE">' +
      "Hallo &amp; willkommen &lt;bei&gt; &quot;Jonas&quot;, wie geht&apos;s?" +
      "</Say></Response>",
  );
});

const CJK_SPEECH = "田中様、お電話ありがとうございます";
test("Japanischer Text kommt unverändert in der Ansage an", () => {
  const out = renderDirectives([say(CJK_SPEECH, VOICE_PROFILE.DE_FEMALE_NEURAL), hangup()]);
  assert.ok(out.includes(`>${CJK_SPEECH}</Say>`), "CJK byte-identisch im Say-Element");
  assert.doesNotMatch(out, /&#\d+;|&x[0-9a-f]+;/i, "keine numerische Escape-Sequenz");
  assert.ok(Buffer.byteLength(out, "utf8") > out.length, "UTF-8 mehrbyte, kein Zeichen verloren");
});
