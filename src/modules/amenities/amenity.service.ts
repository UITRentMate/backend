import { AmenityRepository } from './amenity.repository';
import type { AmenityScope } from './amenity.validation';

export class AmenityService {
  public static async listAmenities(scope?: AmenityScope) {
    const items = await AmenityRepository.findManyByScope(scope);
    return { items };
  }
}
