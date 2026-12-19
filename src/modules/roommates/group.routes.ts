import { Router } from 'express';
import { requireRole } from '../../common/middleware/require-role';
import { RoommateGroupController } from './group.controller';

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
