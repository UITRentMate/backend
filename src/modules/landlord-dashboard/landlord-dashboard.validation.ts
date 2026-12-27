import { z } from 'zod';
import { ApiError } from '../../common/errors/api-error';
import type { LandlordDashboardQuery } from './landlord-dashboard.types';

const landlordDashboardQuerySchema = z.strictObject({
  propertyId: z
    .string({ error: 'Mã khu trọ (propertyId) phải là chuỗi UUID' })
    .uuid('Mã khu trọ (propertyId) không hợp lệ')
    .transform((value) => value.toLowerCase())
    .optional(),
});

function toFieldErrors(error: z.ZodError): Record<string, string[]> {
  const errors: Record<string, string[]> = {};
  for (const issue of error.issues) {
    const field = issue.path.join('.') || '_';
    (errors[field] ??= []).push(issue.message);
  }
  return errors;
}

/**
 * Validate tham số truy vấn cho endpoint GET /api/v1/landlord/dashboard.
 */
export function validateLandlordDashboardQuery(query: unknown): LandlordDashboardQuery {
  const normalized = query === undefined ? {} : query;
  const parsed = landlordDashboardQuerySchema.safeParse(normalized);
  if (!parsed.success) {
    throw new ApiError(
      400,
      'VALIDATION_ERROR',
      'Dữ liệu đầu vào không hợp lệ',
      toFieldErrors(parsed.error),
    );
  }
  return parsed.data;
}
