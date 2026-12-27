import { Router } from 'express';
import { requireRole } from '../../common/middleware/require-role';
import { AdminController } from './admin.controller';

export const adminRouter = Router();

adminRouter.get(
  '/api/v1/admin/users',
  requireRole('ADMIN'),
  AdminController.listUsers,
);

adminRouter.get(
  '/api/v1/admin/users/:userId',
  requireRole('ADMIN'),
  AdminController.getUserDetail,
);

adminRouter.patch(
  '/api/v1/admin/users/:userId/lock',
  requireRole('ADMIN'),
  AdminController.lockUser,
);

adminRouter.patch(
  '/api/v1/admin/users/:userId/unlock',
  requireRole('ADMIN'),
  AdminController.unlockUser,
);

adminRouter.post(
  '/api/v1/admin/users/:userId/warnings',
  requireRole('ADMIN'),
  AdminController.warnUser,
);

adminRouter.get(
  '/api/v1/admin/rooms',
  requireRole('ADMIN'),
  AdminController.listRooms,
);

adminRouter.get(
  '/api/v1/admin/rooms/:roomId',
  requireRole('ADMIN'),
  AdminController.getRoomDetail,
);

adminRouter.patch(
  '/api/v1/admin/rooms/:roomId/lock',
  requireRole('ADMIN'),
  AdminController.lockRoom,
);

adminRouter.patch(
  '/api/v1/admin/rooms/:roomId/unlock',
  requireRole('ADMIN'),
  AdminController.unlockRoom,
);

adminRouter.get(
  '/api/v1/admin/audit-logs',
  requireRole('ADMIN'),
  AdminController.listAuditLogs,
);

adminRouter.get(
  '/api/v1/admin/audit-logs/:logId',
  requireRole('ADMIN'),
  AdminController.getAuditLogDetail,
);
