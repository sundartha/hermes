import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { env as environment } from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isolatedEnvironment } from "../../../test/gemeinsam/umgebung.mjs";
import config from "../astro.config.mjs";

export const GATEWAY_URL = "https://app.sundartha.com";
const WEB_ROOT = fileURLToPath(new URL("..", import.meta.url));
const WORK_PARENT = join(WEB_ROOT, "node_modules");

export function buildSite(prefix, buildDir, { extraArgs = [], env, webRoot = WEB_ROOT } = {}) {
  const workDir = mkdtempSync(join(WORK_PARENT, prefix));
  const distDir = join(workDir, buildDir);
  try {
    execFileSync("npx", ["astro", "build", "--outDir", distDir, ...extraArgs], { cwd: webRoot, stdio: "pipe", env });
  } catch (error) {
    const stderrMsg = error.stderr ? error.stderr.toString() : "";
    const stdoutMsg = error.stdout ? error.stdout.toString() : "";
    const details = [stderrMsg, stdoutMsg].filter(Boolean).join("\n");
    removeBuild(workDir);
    throw new Error(`Astro build failed: ${error.message}${details ? `\nDetails:\n${details}` : ""}`, { cause: error });
  }
  return { workDir, distDir };
}

export function builtSite() {
  const distDir = environment.WEBSITE_DIST;
  if (!distDir) return buildSite("website-", "dist", { env: { ...isolatedEnvironment(), NODE_ENV: "production", PUBLIC_GATEWAY_URL: GATEWAY_URL } });
  if (!existsSync(join(distDir, "index.html"))) {
    throw new Error(`WEBSITE_DIST nennt ${distDir}, dort fehlt index.html. Entweder die Website vorher dorthin bauen oder WEBSITE_DIST weglassen, dann baut der Test selbst.`);
  }
  return { workDir: null, distDir };
}

function viteCacheOf(outDir) {
  const integration = config.integrations.find((i) => i.name === "vite-cache-je-outdir");
  let cacheDir;
  integration.hooks["astro:config:setup"]({
    config: { outDir: pathToFileURL(`${outDir}/`), root: pathToFileURL(`${WEB_ROOT}`) },
    updateConfig: (neu) => {
      cacheDir = neu.vite.cacheDir;
    },
  });
  return cacheDir;
}

export function removeBuild(workDir) {
  if (!workDir) return;
  for (const name of readdirSync(workDir)) {
    rmSync(viteCacheOf(join(workDir, name)), { recursive: true, force: true });
  }
  rmSync(workDir, { recursive: true, force: true });
}

export function withoutShadowContent(html) {
  return html.replace(/<template shadowrootmode[^>]*>[\s\S]*?<\/template>/gu, "");
}
