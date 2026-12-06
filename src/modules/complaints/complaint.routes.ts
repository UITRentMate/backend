import { Router } from 'express';
import { requireRole } from '../../common/middleware/require-role';
import { ComplaintController } from './complaint.controller';
import { requireJsonContentType, uploadOptionalComplaintEvidence } from './complaint.upload';

export const complaintRouter = Router();

complaintRouter.post(
  '/api/v1/complaints',
  requireRole('TENANT', 'LANDLORD'),
  uploadOptionalComplaintEvidence(),
  ComplaintController.createComplaint,
);

complaintRouter.get(
  '/api/v1/complaints',
  requireRole('TENANT', 'LANDLORD', 'ADMIN'),
  ComplaintController.listComplaints,
);

complaintRouter.get(
  '/api/v1/complaints/:complaintId',
  requireRole('TENANT', 'LANDLORD', 'ADMIN'),
  ComplaintController.getComplaintDetail,
);

complaintRouter.post(
  '/api/v1/complaints/:complaintId/evidence',
  requireRole('TENANT', 'LANDLORD'),
  uploadOptionalComplaintEvidence(),
  ComplaintController.submitComplaintEvidence,
);

complaintRouter.patch(
  '/api/v1/admin/complaints/:complaintId/investigate',
  requireRole('ADMIN'),
  ComplaintController.investigateComplaint,
);

complaintRouter.post(
  '/api/v1/admin/complaints/:complaintId/evidence-requests',
  requireRole('ADMIN'),
  requireJsonContentType(),
  ComplaintController.requestComplaintEvidence,
);

complaintRouter.patch(
  '/api/v1/admin/complaints/:complaintId/resolution',
  requireRole('ADMIN'),
  requireJsonContentType(),
  ComplaintController.resolveComplaint,
);
