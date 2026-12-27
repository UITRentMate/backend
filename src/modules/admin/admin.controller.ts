import type { NextFunction, Request, Response } from 'express';
import { ApiError } from '../../common/errors/api-error';
import type { CurrentUser } from '../../common/middleware/require-role';
import { AdminService } from './admin.service';
import {
  validateAdminLogIdParam,
  validateAdminRoomIdParam,
  validateAdminUserIdParam,
  validateListAdminAuditLogsQuery,
  validateListAdminRoomsQuery,
  validateListAdminUsersQuery,
  validateLockAdminRoomBody,
  validateLockAdminUserBody,
  validateUnlockAdminRoomBody,
  validateUnlockAdminUserBody,
  validateWarnAdminUserBody,
} from './admin.validation';

function requireCurrentUser(res: Response): CurrentUser {
  const currentUser = res.locals.currentUser;
  if (!currentUser) {
    throw new ApiError(401, 'UNAUTHORIZED', 'Cần access token');
  }
  return currentUser;
}

export class AdminController {
  public static async listUsers(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const query = validateListAdminUsersQuery(req.query);
      const result = await AdminService.listUsers(query);
      res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  }

  public static async getUserDetail(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const userId = validateAdminUserIdParam(req.params.userId);
      const result = await AdminService.getUserDetail(userId);
      res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  }

  public static async lockUser(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const actor = requireCurrentUser(res);
      const userId = validateAdminUserIdParam(req.params.userId);
      const input = validateLockAdminUserBody(req.body);
      const result = await AdminService.lockUser(userId, input, actor);
      res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  }

  public static async unlockUser(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const actor = requireCurrentUser(res);
      const userId = validateAdminUserIdParam(req.params.userId);
      const input = validateUnlockAdminUserBody(req.body);
      const result = await AdminService.unlockUser(userId, input, actor);
      res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  }

  public static async warnUser(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const actor = requireCurrentUser(res);
      const userId = validateAdminUserIdParam(req.params.userId);
      const input = validateWarnAdminUserBody(req.body);
      const result = await AdminService.warnUser(userId, input, actor);
      res.status(201).json(result);
    } catch (error) {
      next(error);
    }
  }

  public static async listRooms(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const query = validateListAdminRoomsQuery(req.query);
      const result = await AdminService.listRooms(query);
      res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  }

  public static async getRoomDetail(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const roomId = validateAdminRoomIdParam(req.params.roomId);
      const result = await AdminService.getRoomDetail(roomId);
      res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  }

  public static async lockRoom(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const actor = requireCurrentUser(res);
      const roomId = validateAdminRoomIdParam(req.params.roomId);
      const input = validateLockAdminRoomBody(req.body);
      const result = await AdminService.lockRoom(roomId, input, actor);
      res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  }

  public static async unlockRoom(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const actor = requireCurrentUser(res);
      const roomId = validateAdminRoomIdParam(req.params.roomId);
      const input = validateUnlockAdminRoomBody(req.body);
      const result = await AdminService.unlockRoom(roomId, input, actor);
      res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  }

  public static async listAuditLogs(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const query = validateListAdminAuditLogsQuery(req.query);
      const result = await AdminService.listAuditLogs(query);
      res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  }

  public static async getAuditLogDetail(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const logId = validateAdminLogIdParam(req.params.logId);
      const result = await AdminService.getAuditLogDetail(logId);
      res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  }
}
