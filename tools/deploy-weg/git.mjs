import { execFile } from "node:child_process";
import { env } from "node:process";
import { promisify } from "node:util";

const programmLesen = promisify(execFile);

export async function gitLesen(repoDir, argumente) {
  try {
    const { stdout } = await programmLesen("git", argumente, { cwd: repoDir, env: { PATH: env.PATH ?? "" } });
    return stdout;
  } catch {
    return null;
  }
}

export function dateiAusCommit(repoDir, commit, pfad) {
  return gitLesen(repoDir, ["show", commit + ":" + pfad]);
}
