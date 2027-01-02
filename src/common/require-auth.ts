import type { RequestHandler } from 'express';
import { ApiError } from './errors/api-error';
import { verifyAccessTokenClaims } from '../modules/auth/auth.security';

export const requireAuth: RequestHandler = (req, res, next) => {
  const match = /^Bearer (\S+)$/i.exec(req.header('Authorization') ?? '');
  if (!match) throw new ApiError(401, 'UNAUTHORIZED', 'Cần access token');
  const claims = verifyAccessTokenClaims(match[1]);
  res.locals.userId = claims.userId;
  res.locals.tokenVersion = claims.tokenVersion;
  next();
};
