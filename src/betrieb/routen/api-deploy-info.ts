import { Router } from "express";
import { configFingerprint, operatorRoutes } from "../../utils/eingang.ts";
import type { config as Hermeskonfiguration } from "../../config.ts";

export const DEPLOY_INFO_PATH = "/api/admin/deploy-info";

interface Abhaengigkeiten {
  config: typeof Hermeskonfiguration;
  operatorAuth: Parameters<typeof operatorRoutes>[0]["operatorAuth"];
}

export function makeDeployInfoRoutes({ config, operatorAuth }: Abhaengigkeiten): Router {
  const router = Router();
  const operator = operatorRoutes({ router, operatorAuth });

  operator.get(DEPLOY_INFO_PATH, (_req, res) => {
    res.json({ commit: config.server.deployedCommit, configHash: configFingerprint(config) });
  });

  return router;
}
