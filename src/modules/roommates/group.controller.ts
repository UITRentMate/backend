import type { NextFunction, Request, Response } from 'express';
import { ApiError } from '../../common/errors/api-error';
import type { CurrentUser } from '../../common/middleware/require-role';
import { RoommateGroupService } from './group.service';
import {
  validateCreateGroupBody,
  validateCreateInvitationBody,
  validateGroupIdParam,
  validateInvitationIdParam,
  validateJoinByCodeBody,
  validateListInvitationsQuery,
  validateMemberIdParam,
  validateRespondInvitationBody,
  validateTransferLeaderBody,
} from './group.validation';

function requireCurrentUser(res: Response): CurrentUser {
  const currentUser = res.locals.currentUser;
  if (!currentUser) {
    throw new ApiError(401, 'UNAUTHORIZED', 'Cần access token');
  }
  return currentUser;
}

export class RoommateGroupController {
  public static async createGroup(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const currentUser = requireCurrentUser(res);
      const input = validateCreateGroupBody(req.body);
      const result = await RoommateGroupService.createGroup(currentUser.id, input);
      res.status(201).json(result);
    } catch (error) {
      next(error);
    }
  }

  public static async getMyGroup(
    _req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const currentUser = requireCurrentUser(res);
      const result = await RoommateGroupService.getMyGroup(currentUser.id);
      res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  }

  public static async inviteMember(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const currentUser = requireCurrentUser(res);
      const groupId = validateGroupIdParam(req.params.groupId);
      const input = validateCreateInvitationBody(req.body);
      const result = await RoommateGroupService.inviteMember(currentUser.id, groupId, input);
      res.status(201).json(result);
    } catch (error) {
      next(error);
    }
  }

  public static async listInvitations(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const currentUser = requireCurrentUser(res);
      const query = validateListInvitationsQuery(req.query);
      const result = await RoommateGroupService.listInvitations(currentUser.id, query);
      res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  }

  public static async respondInvitation(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const currentUser = requireCurrentUser(res);
      const invitationId = validateInvitationIdParam(req.params.invitationId);
      const input = validateRespondInvitationBody(req.body);
      const result = await RoommateGroupService.respondInvitation(
        currentUser.id,
        invitationId,
        input,
      );
      res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  }

  public static async joinByCode(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const currentUser = requireCurrentUser(res);
      const input = validateJoinByCodeBody(req.body);
      const result = await RoommateGroupService.joinByCode(currentUser.id, input);
      res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  }

  public static async transferLeader(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const currentUser = requireCurrentUser(res);
      const groupId = validateGroupIdParam(req.params.groupId);
      const input = validateTransferLeaderBody(req.body);
      const result = await RoommateGroupService.transferLeader(currentUser.id, groupId, input);
      res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  }

  public static async leaveGroup(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const currentUser = requireCurrentUser(res);
      const groupId = validateGroupIdParam(req.params.groupId);
      const result = await RoommateGroupService.leaveGroup(currentUser.id, groupId);
      res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  }

  public static async removeMember(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const currentUser = requireCurrentUser(res);
      const groupId = validateGroupIdParam(req.params.groupId);
      const memberId = validateMemberIdParam(req.params.memberId);
      const result = await RoommateGroupService.removeMember(currentUser.id, groupId, memberId);
      res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  }

  public static async dissolveGroup(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const currentUser = requireCurrentUser(res);
      const groupId = validateGroupIdParam(req.params.groupId);
      const result = await RoommateGroupService.dissolveGroup(currentUser.id, groupId);
      res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  }
}
