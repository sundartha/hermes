# Beleg Connector-Bild mit weißem Flügel auf Weinrot

`vorher-nachher.jpg`: links vorher, rechts nachher, je das große Bild (`public/brand/hermes-icon.png`) und das eingebettete (`src/utils/brand-icon-data.js`) in 64 und 32 px.

- Hermes nennt beide Bilder in `serverInfo.icons`. `openai-plugin/assets/logo.png` ist eine Kopie des großen.
- Das eingebettete Bild hat 128 px und bleibt unter 10 KB. Sein Grund ist wie im Browser-Tab etwas heller (`#6b2634`).
- Claude zeigt bei eigenen Connectoren laut Berichten von Entwicklern das Favicon der Hauptdomain, nicht dieses Bild (https://github.com/anthropics/claude-ai-mcp/issues/152). ChatGPT nimmt das Bild, das beim Anlegen der App hochgeladen wird (https://github.com/openai/openai-apps-sdk-examples/issues/232).
