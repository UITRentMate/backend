import type { Prisma } from '@prisma/client';
import { prisma } from '../../infrastructure/database/prisma';
import type { AmenityScope } from './amenity.validation';

export class AmenityRepository {
  public static findManyByScope(scope?: AmenityScope) {
    let where: Prisma.AmenityWhereInput = {};
    if (scope === 'PROPERTY') {
      where = { scope: { not: 'ROOM' } };
    } else if (scope === 'ROOM') {
      where = { scope: { not: 'PROPERTY' } };
    } else if (scope === 'BOTH') {
      where = { scope: 'BOTH' };
    }

    return prisma.amenity.findMany({
      where,
      select: { id: true, name: true, scope: true },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    });
  }
}
