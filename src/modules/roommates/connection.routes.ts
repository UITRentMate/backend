import { Router } from 'express';
import { requireRole } from '../../common/middleware/require-role';
import { ConnectionController } from './connection.controller';

export const connectionRouter = Router();

connectionRouter.post(
  '/api/v1/roommate-connections',
  requireRole('TENANT'),
  ConnectionController.createConnection,
);

connectionRouter.get(
  '/api/v1/roommate-connections',
  requireRole('TENANT'),
  ConnectionController.listConnections,
);

connectionRouter.patch(
  '/api/v1/roommate-connections/:connectionId/accept',
  requireRole('TENANT'),
  ConnectionController.acceptConnection,
);

connectionRouter.patch(
  '/api/v1/roommate-connections/:connectionId/reject',
  requireRole('TENANT'),
  ConnectionController.rejectConnection,
);

connectionRouter.patch(
  '/api/v1/roommate-connections/:connectionId/cancel',
  requireRole('TENANT'),
  ConnectionController.cancelConnection,
);
