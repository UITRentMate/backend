import { ComplaintService } from './complaint.service';

export { complaintRouter } from './complaint.routes';
export { ComplaintService } from './complaint.service';

export const hasOpenComplaintForContract = ComplaintService.hasOpenComplaintForContract;
