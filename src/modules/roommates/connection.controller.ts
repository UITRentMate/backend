import type { NextFunction, Request, Response } from 'express';
import { ApiError } from '../../common/errors/api-error';
import type { CurrentUser } from '../../common/middleware/require-role';
import { ConnectionService } from './connection.service';
import {
  validateConnectionIdParam,
  validateCreateConnectionBody,
  validateListConnectionsQuery,
} from './connection.validation';

function requireCurrentUser(res: Response): CurrentUser {
  const currentUser = res.locals.currentUser;
  if (!currentUser) {
    throw new ApiError(401, 'UNAUTHORIZED', 'Cần access token');
  }
  return currentUser;
}

export class ConnectionController {
  public static async createConnection(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const currentUser = requireCurrentUser(res);
      const input = validateCreateConnectionBody(req.body);
      const result = await ConnectionService.createConnection(currentUser.id, input);
      res.status(201).json(result);
    } catch (error) {
      next(error);
    }
  }

  public static async listConnections(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const currentUser = requireCurrentUser(res);
      const query = validateListConnectionsQuery(req.query);
      const result = await ConnectionService.listConnections(currentUser.id, query);
      res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  }

  public static async acceptConnection(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const currentUser = requireCurrentUser(res);
      const connectionId = validateConnectionIdParam(req.params.connectionId);
      const result = await ConnectionService.acceptConnection(currentUser.id, connectionId);
      res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  }

  public static async rejectConnection(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const currentUser = requireCurrentUser(res);
      const connectionId = validateConnectionIdParam(req.params.connectionId);
      const result = await ConnectionService.rejectConnection(currentUser.id, connectionId);
      res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  }

  public static async cancelConnection(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const currentUser = requireCurrentUser(res);
      const connectionId = validateConnectionIdParam(req.params.connectionId);
      const result = await ConnectionService.cancelConnection(currentUser.id, connectionId);
      res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  }
}
