import { type NextFunction, type Request, type Response, Router } from 'express';
import { ApiError } from '../../common/errors/api-error';
import { requireRole } from '../../common/middleware/require-role';
import { RoommateGroupController } from './group.controller';

const JOIN_BY_CODE_WINDOW_MS = 60_000;
const JOIN_BY_CODE_MAX_REQUESTS = 10;
const joinByCodeAttempts = new Map<string, { count: number; resetAt: number }>();

function joinByCodeRateLimit(req: Request, res: Response, next: NextFunction): void {
  const key = res.locals.currentUser?.id ?? req.ip ?? 'anonymous';
  const now = Date.now();
  const existing = joinByCodeAttempts.get(key);

  if (!existing || existing.resetAt <= now) {
    if (joinByCodeAttempts.size > 1000) {
      for (const [entryKey, entry] of joinByCodeAttempts) {
        if (entry.resetAt <= now) {
          joinByCodeAttempts.delete(entryKey);
        }
      }
    }
    joinByCodeAttempts.set(key, { count: 1, resetAt: now + JOIN_BY_CODE_WINDOW_MS });
    next();
    return;
  }

  if (existing.count >= JOIN_BY_CODE_MAX_REQUESTS) {
    next(
      new ApiError(
        429,
        'RATE_LIMIT_EXCEEDED',
        'Bạn đã thử nhập mã nhóm quá nhiều lần. Vui lòng thử lại sau 1 phút',
      ),
    );
    return;
  }

  existing.count += 1;
  next();
}

export const roommateGroupRouter = Router();

roommateGroupRouter.post(
  '/api/v1/roommate-groups',
  requireRole('TENANT'),
  RoommateGroupController.createGroup,
);

roommateGroupRouter.get(
  '/api/v1/roommate-groups/me',
  requireRole('TENANT'),
  RoommateGroupController.getMyGroup,
);

roommateGroupRouter.post(
  '/api/v1/roommate-groups/join-by-code',
  requireRole('TENANT'),
  joinByCodeRateLimit,
  RoommateGroupController.joinByCode,
);

roommateGroupRouter.post(
  '/api/v1/roommate-groups/:groupId/invitations',
  requireRole('TENANT'),
  RoommateGroupController.inviteMember,
);

roommateGroupRouter.get(
  '/api/v1/roommate-group-invitations',
  requireRole('TENANT'),
  RoommateGroupController.listInvitations,
);

roommateGroupRouter.patch(
  '/api/v1/roommate-group-invitations/:invitationId/respond',
  requireRole('TENANT'),
  RoommateGroupController.respondInvitation,
);

roommateGroupRouter.patch(
  '/api/v1/roommate-groups/:groupId/transfer-leader',
  requireRole('TENANT'),
  RoommateGroupController.transferLeader,
);

roommateGroupRouter.post(
  '/api/v1/roommate-groups/:groupId/leave',
  requireRole('TENANT'),
  RoommateGroupController.leaveGroup,
);

roommateGroupRouter.patch(
  '/api/v1/roommate-groups/:groupId/members/:memberId/remove',
  requireRole('TENANT'),
  RoommateGroupController.removeMember,
);

roommateGroupRouter.patch(
  '/api/v1/roommate-groups/:groupId/dissolve',
  requireRole('TENANT'),
  RoommateGroupController.dissolveGroup,
);
