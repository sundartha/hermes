import { createHash } from "node:crypto";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "astro/config";

const HASH_LAENGE = 12;

const viteCacheJeOutDir = {
  name: "vite-cache-je-outdir",
  hooks: {
    "astro:config:setup": ({ config, updateConfig }) => {
      const ausgabe = fileURLToPath(config.outDir);
      const hash = createHash("sha256").update(ausgabe).digest("hex").slice(0, HASH_LAENGE);
      const ziel = `${basename(ausgabe)}-${hash}`;
      const cacheDir = new URL(`./node_modules/.vite-${ziel}/`, config.root);
      updateConfig({ cacheDir: new URL("./astro/", cacheDir), vite: { cacheDir: fileURLToPath(cacheDir) } });
    },
  },
};

export default defineConfig({
  site: "https://sundartha.com",
  output: "static",
  integrations: [viteCacheJeOutDir],
  build: {
    inlineStylesheets: "never",
  },
  vite: {
    server: {
      fs: {
        allow: [".", "../../src/ui"].map((pfad) => fileURLToPath(new URL(pfad, import.meta.url))),
      },
    },
    build: {
      assetsInlineLimit: 0,
    },
  },
});
