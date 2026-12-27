# Vorlage: Anrufkarte mit Flügel und Büste

Dieser Zweig wird nie gemergt. Er zeigt, wie die Anrufkarte aussehen und sich bewegen soll.

- `anruf.html`, `nicht-erreicht.html`, `dunkel.html`, `handy.html`: im Browser öffnen, der Ablauf spielt von selbst.
- `szene.js`: die Bewegung (Flügel, Büste als gedämpfte Feder, Wörter im Sprechtakt, Linie). Texte und Zeitplan (`plan`) sind Beispiel; im Widget lösen echte Daten die Schritte aus.
- `bueste-*.webp`, `fluegel.png`: die Bilder.
- `probe-website.diff`: lauffähige Probe auf master 79438dfd. Sie setzt die echte Anrufkarte in die Geschichte der Website ein (Shadow DOM, `Karte` aus `src/ui/widgets/call/karte.ts`). Sie zeigt nur, dass der Weg geht, und ist kein fertiger Code.
