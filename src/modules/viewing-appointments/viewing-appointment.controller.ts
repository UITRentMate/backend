import type { Request, Response, NextFunction } from 'express';
import { ApiError } from '../../common/errors/api-error';
import { ViewingAppointmentService } from './viewing-appointment.service';
import {
  validateCreateViewingAppointment,
  validateCreateExternalViewingAppointment,
  validateConfirmViewingAppointment,
  validateRescheduleViewingAppointment,
  validateRejectViewingAppointment,
  validateCancelViewingAppointment,
  validateAppointmentId,
  validateViewingAppointmentListQuery,
} from './viewing-appointment.validation';

function requireCurrentUser(res: Response) {
  const user = res.locals.currentUser;
  if (!user) {
    throw new ApiError(401, 'UNAUTHORIZED', 'Tài khoản không tồn tại hoặc phiên đăng nhập không hợp lệ');
  }
  return user;
}
export class ViewingAppointmentController {
  /**
   * POST /api/v1/viewing-appointments (VIEW-01)
   */
  public static async createAppointment(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const tenantId = res.locals.userId as string;
      const input = validateCreateViewingAppointment(req.body);
      const result = await ViewingAppointmentService.createAppointment(tenantId, input);
      res.status(201).json(result);
    } catch (error) {
      next(error);
    }
  }

  /**
   * GET /api/v1/viewing-appointments (VIEW-02)
   */
  public static async getViewingAppointments(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const user = requireCurrentUser(res);
      const query = validateViewingAppointmentListQuery(req.query);
      const result = await ViewingAppointmentService.getAppointmentList(user, query);
      res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  }

  /**
   * GET /api/v1/viewing-appointments/:appointmentId (VIEW-03)
   */
  public static async getViewingAppointmentDetail(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const user = requireCurrentUser(res);
      const appointmentId = validateAppointmentId(req.params.appointmentId);
      const result = await ViewingAppointmentService.getAppointmentDetail(user, appointmentId);
      res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  }

  /**
   * PATCH /api/v1/viewing-appointments/:appointmentId/confirm (VIEW-04)
   */
  public static async confirmAppointment(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const landlordId = res.locals.userId as string;
      const appointmentId = validateAppointmentId(req.params.appointmentId);
      const input = validateConfirmViewingAppointment(req.body);
      const result = await ViewingAppointmentService.confirmAppointment(
        landlordId,
        appointmentId,
        input,
      );
      res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  }

  /**
   * POST /api/v1/landlord/viewing-appointments/external
   */
  public static async createExternalAppointment(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const landlordId = res.locals.userId as string;
      const input = validateCreateExternalViewingAppointment(req.body);
      const result = await ViewingAppointmentService.createExternalAppointment(landlordId, input);
      res.status(201).json(result);
    } catch (error) {
      next(error);
    }
  }

  /**
   * PATCH /api/v1/viewing-appointments/:appointmentId/reschedule
   */
  public static async rescheduleAppointment(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const landlordId = res.locals.userId as string;
      const appointmentId = validateAppointmentId(req.params.appointmentId);
      const input = validateRescheduleViewingAppointment(req.body);
      const result = await ViewingAppointmentService.rescheduleAppointment(
        landlordId,
        appointmentId,
        input,
      );
      res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  }

  /**
   * PATCH /api/v1/viewing-appointments/:appointmentId/complete
   */
  public static async completeAppointment(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const landlordId = res.locals.userId as string;
      const appointmentId = validateAppointmentId(req.params.appointmentId);
      const result = await ViewingAppointmentService.completeAppointment(
        landlordId,
        appointmentId,
      );
      res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  }

  /**
   * PATCH /api/v1/viewing-appointments/:appointmentId/reject (VIEW-06)
   */
  public static async rejectAppointment(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const landlordId = res.locals.userId as string;
      const appointmentId = validateAppointmentId(req.params.appointmentId);
      const input = validateRejectViewingAppointment(req.body);
      const result = await ViewingAppointmentService.rejectAppointment(
        landlordId,
        appointmentId,
        input,
      );
      res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  }

  /**
   * PATCH /api/v1/viewing-appointments/:appointmentId/cancel (VIEW-07)
   */
  public static async cancelAppointment(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const user = requireCurrentUser(res);
      const appointmentId = validateAppointmentId(req.params.appointmentId);
      const input = validateCancelViewingAppointment(req.body);
      const result = await ViewingAppointmentService.cancelAppointment(
        user,
        appointmentId,
        input,
      );
      res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  }
}
