import { NextFunction, Request, Response } from "express";
import createHttpError from "http-errors";
import { AuthRequest } from "../../types";

/** Restrict route access to users whose JWT role is in the allowed list. */
export const canAccess = (roles: string[]) => {
  return (req: Request, _res: Response, next: NextFunction) => {
    const authReq = req as AuthRequest;
    const roleFromToken = authReq.auth?.role;

    if (!roleFromToken || !roles.includes(roleFromToken)) {
      return next(createHttpError(403, "You don't have enough permissions"));
    }

    next();
  };
};
