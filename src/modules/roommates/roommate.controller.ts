import type { NextFunction, Request, Response } from 'express';
import { ApiError } from '../../common/errors/api-error';
import type { CurrentUser } from '../../common/middleware/require-role';
import { RoommateService } from './roommate.service';
import {
  validateListRoommateCandidatesQuery,
  validateProfileIdParam,
  validateUpdateRoommateVisibilityBody,
  validateUpsertRoommateProfileBody,
} from './roommate.validation';

function requireCurrentUser(res: Response): CurrentUser {
  const currentUser = res.locals.currentUser;
  if (!currentUser) {
    throw new ApiError(401, 'UNAUTHORIZED', 'Cần access token');
  }
  return currentUser;
}

export class RoommateController {
  public static async upsertMyProfile(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const currentUser = requireCurrentUser(res);
      const input = validateUpsertRoommateProfileBody(req.body);
      const result = await RoommateService.upsertMyProfile(currentUser.id, input);
      res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  }

  public static async getMyProfile(
    _req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const currentUser = requireCurrentUser(res);
      const result = await RoommateService.getMyProfile(currentUser.id);
      res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  }

  public static async updateMyVisibility(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const currentUser = requireCurrentUser(res);
      const input = validateUpdateRoommateVisibilityBody(req.body);
      const result = await RoommateService.updateMyVisibility(currentUser.id, input);
      res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  }

  public static async listCandidates(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const currentUser = requireCurrentUser(res);
      const query = validateListRoommateCandidatesQuery(req.query);
      const result = await RoommateService.listCandidates(currentUser.id, query);
      res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  }

  public static async getCandidateDetail(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const currentUser = requireCurrentUser(res);
      const profileId = validateProfileIdParam(req.params.profileId);
      const result = await RoommateService.getCandidateDetail(currentUser.id, profileId);
      res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  }

  public static async getCandidateCompatibility(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const currentUser = requireCurrentUser(res);
      const profileId = validateProfileIdParam(req.params.profileId);
      const result = await RoommateService.getCandidateCompatibility(currentUser.id, profileId);
      res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  }
}
