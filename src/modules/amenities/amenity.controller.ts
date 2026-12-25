import type { NextFunction, Request, Response } from 'express';
import { AmenityService } from './amenity.service';
import { validateAmenityScopeQuery } from './amenity.validation';

export class AmenityController {
  public static async listAmenities(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const scope = validateAmenityScopeQuery(req.query as Record<string, unknown>);
      const result = await AmenityService.listAmenities(scope);
      res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  }
}
