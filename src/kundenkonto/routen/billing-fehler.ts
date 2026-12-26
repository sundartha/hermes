import type { Request, Response } from "express";
import { HTTP_BAD_GATEWAY, antworteFehler } from "../../utils/eingang.ts";

export const billingUnavailable = (res: Response): unknown => antworteFehler(res, HTTP_BAD_GATEWAY, "billing_unavailable");

export function asyncBilling(fn: (req: Request, res: Response) => Promise<unknown>, onError: (res: Response, req: Request) => unknown) {
  return (req: Request, res: Response): void => {
    fn(req, res).catch((err: unknown) => {
      console.error(`self-service billing route failed: ${err instanceof Error ? err.message : String(err)}`);
      if (!res.headersSent) onError(res, req);
    });
  };
}
