import type { Prisma } from '@prisma/client';
import { LANDLORD_APPLICATION_STATUS } from '../../common/constants/phase3-status';
import { prisma } from '../../infrastructure/database/prisma';
import type {
  AdminLandlordVerificationListQuery,
  AdminLandlordVerificationRecord,
  ApplicantEligibilityRecord,
  CreateLandlordApplicationData,
  LandlordVerificationRecord,
  LockedLandlordApplicationRecord,
} from './landlord-verification.types';

export const LANDLORD_VERIFICATION_SELECT = {
  id: true,
  userId: true,
  status: true,
  cccdFrontUrl: true,
  cccdBackUrl: true,
  ownershipProofUrl: true,
  rejectionReason: true,
  submittedAt: true,
  reviewedAt: true,
  documentsDeletedAt: true,
} as const satisfies Prisma.LandlordApplicationSelect;

export const ADMIN_LANDLORD_VERIFICATION_SELECT = {
  ...LANDLORD_VERIFICATION_SELECT,
  user: {
    select: {
      id: true,
      fullName: true,
      email: true,
      phone: true,
      role: true,
      accountStatus: true,
    },
  },
  reviewer: {
    select: {
      id: true,
      fullName: true,
    },
  },
} as const satisfies Prisma.LandlordApplicationSelect;

type LandlordApplicationDbClient = Pick<Prisma.TransactionClient, 'landlordApplication'>;

export class LandlordVerificationRepository {
  /**
   * Lấy thông tin quyền và trạng thái tài khoản của người nộp hồ sơ để pre-check trước khi upload.
   */
  public static async findApplicantById(
    userId: string,
  ): Promise<ApplicantEligibilityRecord | null> {
    return prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        role: true,
        accountStatus: true,
      },
    });
  }

  /**
   * Khóa bản ghi user (FOR UPDATE) trong transaction để chống TOCTOU về role, accountStatus và hồ sơ PENDING đồng thời.
   */
  public static async lockApplicantForUpdate(
    tx: Prisma.TransactionClient,
    userId: string,
  ): Promise<ApplicantEligibilityRecord | null> {
    const rows = await tx.$queryRaw<
      Array<{ id: string; role: string; account_status: string }>
    >`
      SELECT id, role, account_status
      FROM users
      WHERE id = ${userId}::uuid
      FOR UPDATE
    `;
    const row = Array.isArray(rows) ? rows[0] : undefined;
    if (!row) {
      return null;
    }

    return {
      id: row.id,
      role: row.role,
      accountStatus: row.account_status,
    };
  }

  /**
   * Kiểm tra người dùng hiện có hồ sơ xác minh Chủ trọ nào đang ở trạng thái PENDING hay không.
   */
  public static async hasPendingApplication(
    userId: string,
    db: LandlordApplicationDbClient = prisma,
  ): Promise<boolean> {
    const pending = await db.landlordApplication.findFirst({
      where: {
        userId,
        status: LANDLORD_APPLICATION_STATUS.PENDING,
      },
      select: { id: true },
    });

    return Boolean(pending);
  }

  /**
   * Tạo mới một hồ sơ xác minh Chủ trọ trạng thái PENDING trong transaction (không bao giờ ghi đè hồ sơ REJECTED cũ).
   */
  public static async createApplicationInTx(
    tx: Prisma.TransactionClient,
    data: CreateLandlordApplicationData,
  ): Promise<LandlordVerificationRecord> {
    return tx.landlordApplication.create({
      data: {
        userId: data.userId,
        cccdFrontUrl: data.cccdFrontUrl,
        cccdBackUrl: data.cccdBackUrl,
        ownershipProofUrl: data.ownershipProofUrl,
        status: LANDLORD_APPLICATION_STATUS.PENDING,
        ...(data.kycConsentAt !== undefined ? { kycConsentAt: data.kycConsentAt } : {}),
        ...(data.kycConsentVersion !== undefined
          ? { kycConsentVersion: data.kycConsentVersion }
          : {}),
      },
      select: LANDLORD_VERIFICATION_SELECT,
    });
  }

  /**
   * Lấy danh sách ID các Admin đang hoạt động (ACTIVE) trong transaction để gửi thông báo KYC mới.
   */
  public static async findActiveAdminIdsInTx(
    tx: Prisma.TransactionClient,
  ): Promise<string[]> {
    const admins = await tx.user.findMany({
      where: {
        role: 'ADMIN',
        accountStatus: 'ACTIVE',
      },
      select: { id: true },
    });
    return admins.map((admin) => admin.id);
  }

  /**
   * Lấy toàn bộ lịch sử hồ sơ xác minh Chủ trọ của người dùng hiện tại, mới nhất lên đầu.
   */
  public static async findApplicationsByUserId(
    userId: string,
  ): Promise<LandlordVerificationRecord[]> {
    return prisma.landlordApplication.findMany({
      where: { userId },
      orderBy: [{ submittedAt: 'desc' }, { id: 'desc' }],
      select: LANDLORD_VERIFICATION_SELECT,
    });
  }

  /**
   * Lấy danh sách hồ sơ xác minh Chủ trọ có phân trang và lọc trạng thái dành cho Admin (LAND-04).
   */
  public static async findAdminApplications(
    query: AdminLandlordVerificationListQuery,
  ): Promise<{ items: AdminLandlordVerificationRecord[]; total: number }> {
    const where: Prisma.LandlordApplicationWhereInput = {
      ...(query.status ? { status: query.status } : {}),
      ...(query.applicantId ? { userId: query.applicantId } : {}),
    };
    const skip = (query.page - 1) * query.limit;
    const take = query.limit;

    const [items, total] = await Promise.all([
      prisma.landlordApplication.findMany({
        where,
        orderBy: [{ submittedAt: 'desc' }, { id: 'desc' }],
        skip,
        take,
        select: ADMIN_LANDLORD_VERIFICATION_SELECT,
      }),
      prisma.landlordApplication.count({ where }),
    ]);

    return { items, total };
  }

  /**
   * Lấy chi tiết một hồ sơ xác minh Chủ trọ theo ID dành cho Admin (LAND-05).
   */
  public static async findAdminApplicationById(
    applicationId: string,
    db: LandlordApplicationDbClient = prisma,
  ): Promise<AdminLandlordVerificationRecord | null> {
    return db.landlordApplication.findUnique({
      where: { id: applicationId },
      select: ADMIN_LANDLORD_VERIFICATION_SELECT,
    });
  }

  /**
   * Khóa bản ghi hồ sơ xác minh Chủ trọ (FOR UPDATE) trong transaction để chống duyệt/từ chối trùng lặp đồng thời.
   */
  public static async lockApplicationForUpdate(
    tx: Prisma.TransactionClient,
    applicationId: string,
  ): Promise<LockedLandlordApplicationRecord | null> {
    const rows = await tx.$queryRaw<
      Array<{ id: string; user_id: string; status: string }>
    >`
      SELECT id, user_id, status
      FROM landlord_applications
      WHERE id = ${applicationId}::uuid
      FOR UPDATE
    `;
    const row = Array.isArray(rows) ? rows[0] : undefined;
    if (!row) {
      return null;
    }

    return {
      id: row.id,
      userId: row.user_id,
      status: row.status,
    };
  }

  /**
   * Đánh dấu hồ sơ xác minh Chủ trọ là APPROVED trong transaction (chỉ khi đang PENDING).
   */
  public static async markApplicationApprovedInTx(
    tx: Prisma.TransactionClient,
    params: { applicationId: string; reviewerId: string; reviewedAt: Date },
  ): Promise<number> {
    const result = await tx.landlordApplication.updateMany({
      where: {
        id: params.applicationId,
        status: LANDLORD_APPLICATION_STATUS.PENDING,
      },
      data: {
        status: LANDLORD_APPLICATION_STATUS.APPROVED,
        reviewerId: params.reviewerId,
        reviewedAt: params.reviewedAt,
      },
    });
    return result.count;
  }

  /**
   * Đánh dấu hồ sơ xác minh Chủ trọ là REJECTED kèm lý do từ chối trong transaction (chỉ khi đang PENDING).
   */
  public static async markApplicationRejectedInTx(
    tx: Prisma.TransactionClient,
    params: {
      applicationId: string;
      reviewerId: string;
      reviewedAt: Date;
      rejectionReason: string;
    },
  ): Promise<number> {
    const result = await tx.landlordApplication.updateMany({
      where: {
        id: params.applicationId,
        status: LANDLORD_APPLICATION_STATUS.PENDING,
      },
      data: {
        status: LANDLORD_APPLICATION_STATUS.REJECTED,
        reviewerId: params.reviewerId,
        reviewedAt: params.reviewedAt,
        rejectionReason: params.rejectionReason,
      },
    });
    return result.count;
  }

  /**
   * Nâng quyền người dùng lên LANDLORD trong transaction khi hồ sơ xác minh được phê duyệt.
   */
  public static async upgradeUserToLandlordInTx(
    tx: Prisma.TransactionClient,
    userId: string,
  ): Promise<void> {
    await tx.user.update({
      where: { id: userId },
      data: { role: 'LANDLORD' },
      select: { id: true },
    });
  }
}
