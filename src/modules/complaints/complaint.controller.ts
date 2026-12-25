import type { NextFunction, Request, Response } from 'express';
import { ApiError } from '../../common/errors/api-error';
import type { CurrentUser } from '../../common/middleware/require-role';
import { ComplaintService } from './complaint.service';
import {
  validateComplaintId,
  validateCreateComplaintBody,
  validateListComplaintsQuery,
  validateRequestComplaintEvidenceBody,
  validateResolveComplaintBody,
  validateSubmitComplaintEvidenceBody,
} from './complaint.validation';

function requireCurrentUser(res: Response): CurrentUser {
  const currentUser = res.locals.currentUser;
  if (!currentUser) {
    throw new ApiError(401, 'UNAUTHORIZED', 'Cần access token');
  }
  return currentUser;
}

export class ComplaintController {
  public static async createComplaint(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const currentUser = requireCurrentUser(res);
      const input = validateCreateComplaintBody(req.body);
      const result = await ComplaintService.createComplaint(input, req.file, currentUser);
      res.status(201).json(result);
    } catch (error) {
      next(error);
    }
  }

  public static async listComplaints(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const currentUser = requireCurrentUser(res);
      const query = validateListComplaintsQuery(req.query);
      const result = await ComplaintService.listComplaints(query, currentUser);
      res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  }

  public static async getComplaintDetail(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const currentUser = requireCurrentUser(res);
      const complaintId = validateComplaintId(req.params.complaintId);
      const result = await ComplaintService.getComplaintDetail(complaintId, currentUser);
      res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  }

  public static async submitComplaintEvidence(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const currentUser = requireCurrentUser(res);
      const complaintId = validateComplaintId(req.params.complaintId);
      const input = validateSubmitComplaintEvidenceBody(req.body, Boolean(req.file));
      const result = await ComplaintService.submitComplaintEvidence(
        complaintId,
        input,
        req.file,
        currentUser,
      );
      res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  }

  public static async investigateComplaint(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const currentUser = requireCurrentUser(res);
      const complaintId = validateComplaintId(req.params.complaintId);
      const result = await ComplaintService.investigateComplaint(complaintId, currentUser);
      res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  }

  public static async requestComplaintEvidence(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const currentUser = requireCurrentUser(res);
      const complaintId = validateComplaintId(req.params.complaintId);
      const input = validateRequestComplaintEvidenceBody(req.body);
      const result = await ComplaintService.requestComplaintEvidence(
        complaintId,
        input,
        currentUser,
      );
      res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  }

  public static async resolveComplaint(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const currentUser = requireCurrentUser(res);
      const complaintId = validateComplaintId(req.params.complaintId);
      const input = validateResolveComplaintBody(req.body);
      const result = await ComplaintService.resolveComplaint(complaintId, input, currentUser);
      res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  }
}
