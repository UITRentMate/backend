import { Router } from 'express';
import { requireRole } from '../../common/middleware/require-role';
import { connectionRouter } from './connection.routes';
import { roommateGroupRouter } from './group.routes';
import { RoommateController } from './roommate.controller';

export const roommateRouter = Router();

roommateRouter.put(
  '/api/v1/roommate-profiles/me',
  requireRole('TENANT'),
  RoommateController.upsertMyProfile,
);

roommateRouter.get(
  '/api/v1/roommate-profiles/me',
  requireRole('TENANT'),
  RoommateController.getMyProfile,
);

roommateRouter.patch(
  '/api/v1/roommate-profiles/me/visibility',
  requireRole('TENANT'),
  RoommateController.updateMyVisibility,
);

roommateRouter.get(
  '/api/v1/roommate-matches/candidates',
  requireRole('TENANT'),
  RoommateController.listCandidates,
);

roommateRouter.get(
  '/api/v1/roommate-matches/:profileId',
  requireRole('TENANT'),
  RoommateController.getCandidateDetail,
);

roommateRouter.get(
  '/api/v1/roommate-matches/:profileId/compatibility',
  requireRole('TENANT'),
  RoommateController.getCandidateCompatibility,
);

roommateRouter.use(connectionRouter);
roommateRouter.use(roommateGroupRouter);
