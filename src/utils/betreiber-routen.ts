import type { NextFunction, Request, RequestHandler, Response, Router } from "express";

interface Betreiberanmeldung {
  webAuthMw: RequestHandler;
  adminMw: RequestHandler;
}

type Eintragen = (pfad: string, ...handler: RequestHandler[]) => unknown;
type Bearbeiter = (req: Request, res: Response, next: NextFunction) => unknown;
type Registrierung = (pfad: string, handler: Bearbeiter) => void;

export function operatorRoutes({
  router,
  operatorAuth,
}: {
  router: Pick<Router, "get" | "post">;
  operatorAuth: Betreiberanmeldung | null | undefined;
}): { get: Registrierung; post: Registrierung } {
  const guarded = (register: Eintragen): Registrierung => (path, handler) => {
    if (!operatorAuth) return;
    register(path, operatorAuth.webAuthMw, operatorAuth.adminMw, handler);
  };
  return {
    get: guarded(router.get.bind(router)),
    post: guarded(router.post.bind(router)),
  };
}
