import type { Prisma, PrismaClient } from '@prisma/client';
import { OPEN_DEBT_INVOICE_STATUSES } from '../../common/constants/billing.constants';
import { LIVE_CONTRACT_STATUSES } from '../../common/constants/phase3-status';
import { ROOMMATE_PROFILE_STATUS } from '../../common/constants/roommate.constants';

export const EXPORT_COLLECTION_LIMIT = 500;
export const EXPORT_COLLECTION_TAKE = EXPORT_COLLECTION_LIMIT + 1;

export type UsersPrivacyDbClient = Pick<
  PrismaClient,
  | 'user'
  | 'landlordApplication'
  | 'contract'
  | 'invoice'
  | 'viewingAppointment'
  | 'complaint'
  | 'aiMessage'
  | 'auditLog'
  | '$transaction'
>;

export type UsersPrivacyTxClient = Prisma.TransactionClient;

export const EXPORT_USER_SELECT = {
  id: true,
  fullName: true,
  email: true,
  phone: true,
  role: true,
  accountStatus: true,
  avatarUrl: true,
  dateOfBirth: true,
  address: true,
  idCardNumber: true,
  idCardIssuedDate: true,
  idCardIssuedPlace: true,
  hasBadDebt: true,
  termsAcceptedAt: true,
  privacyConsentVersion: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.UserSelect;

export const UsersPrivacyRepository = {
  async findExportUser(db: UsersPrivacyDbClient, userId: string) {
    return db.user.findUnique({
      where: { id: userId },
      select: EXPORT_USER_SELECT,
    });
  },

  async findExportLandlordApplications(db: UsersPrivacyDbClient, userId: string) {
    return db.landlordApplication.findMany({
      where: { userId },
      orderBy: { submittedAt: 'desc' },
      take: EXPORT_COLLECTION_TAKE,
      select: {
        id: true,
        status: true,
        rejectionReason: true,
        submittedAt: true,
        reviewedAt: true,
        kycConsentAt: true,
        kycConsentVersion: true,
        documentsDeletedAt: true,
        cccdFrontUrl: true,
        cccdBackUrl: true,
        ownershipProofUrl: true,
      },
    });
  },

  async findExportContracts(db: UsersPrivacyDbClient, userId: string) {
    return db.contract.findMany({
      where: {
        OR: [
          { tenantId: userId },
          { contractResidents: { some: { userId } } },
          { room: { property: { landlordId: userId } } },
        ],
      },
      orderBy: { startDate: 'desc' },
      take: EXPORT_COLLECTION_TAKE,
      select: {
        id: true,
        startDate: true,
        endDate: true,
        status: true,
        pendingMoveout: true,
        rentSnapshot: true,
        depositSnapshot: true,
        electricityRate: true,
        waterRate: true,
        depositCarried: true,
        acceptedAt: true,
        activatedAt: true,
        room: {
          select: {
            roomCode: true,
            property: {
              select: {
                name: true,
              },
            },
          },
        },
      },
    });
  },

  async findExportInvoices(db: UsersPrivacyDbClient, userId: string) {
    return db.invoice.findMany({
      where: { contract: { tenantId: userId } },
      orderBy: { createdAt: 'desc' },
      take: EXPORT_COLLECTION_TAKE,
      select: {
        id: true,
        contractId: true,
        invoiceType: true,
        billingMonth: true,
        status: true,
        baseAmount: true,
        oldDebt: true,
        totalAmount: true,
        paidAmount: true,
        lateFee: true,
        isWaterEstimated: true,
        dueAt: true,
        issuedAt: true,
        paidAt: true,
        createdAt: true,
      },
    });
  },

  async findExportViewingAppointments(db: UsersPrivacyDbClient, userId: string) {
    return db.viewingAppointment.findMany({
      where: { tenantId: userId },
      orderBy: { createdAt: 'desc' },
      take: EXPORT_COLLECTION_TAKE,
      select: {
        id: true,
        roomId: true,
        status: true,
        note: true,
        rejectionReason: true,
        cancellationReason: true,
        createdAt: true,
        room: {
          select: {
            roomCode: true,
            property: {
              select: {
                name: true,
              },
            },
          },
        },
      },
    });
  },

  async findExportComplaints(db: UsersPrivacyDbClient, userId: string) {
    return db.complaint.findMany({
      where: { reporterId: userId },
      orderBy: { createdAt: 'desc' },
      take: EXPORT_COLLECTION_TAKE,
      select: {
        id: true,
        subject: true,
        reason: true,
        description: true,
        status: true,
        resolution: true,
        createdAt: true,
        updatedAt: true,
      },
    });
  },

  async findExportAiMessages(db: UsersPrivacyDbClient, userId: string) {
    return db.aiMessage.findMany({
      where: { conversation: { userId } },
      orderBy: { createdAt: 'desc' },
      take: EXPORT_COLLECTION_TAKE,
      select: {
        id: true,
        role: true,
        content: true,
        createdAt: true,
      },
    });
  },

  async lockUserForUpdate(tx: UsersPrivacyTxClient, userId: string): Promise<boolean> {
    const rows = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id
      FROM users
      WHERE id = ${userId}::uuid
      FOR UPDATE
    `;
    return Array.isArray(rows) && rows.length > 0;
  },

  async findUserForAnonymize(tx: UsersPrivacyTxClient, userId: string) {
    return tx.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        accountStatus: true,
        role: true,
        hasBadDebt: true,
        passwordHash: true,
        avatarCloudinaryPublicId: true,
      },
    });
  },

  async countBlockingContracts(tx: UsersPrivacyTxClient, userId: string): Promise<number> {
    return tx.contract.count({
      where: {
        AND: [
          {
            OR: [
              { status: { in: [...LIVE_CONTRACT_STATUSES] } },
              { status: 'EXPIRED', pendingMoveout: true },
            ],
          },
          {
            OR: [
              { tenantId: userId },
              { contractResidents: { some: { userId, leftAt: null } } },
              { room: { property: { landlordId: userId } } },
            ],
          },
        ],
      },
    });
  },

  async countOpenDebtInvoices(tx: UsersPrivacyTxClient, userId: string): Promise<number> {
    return tx.invoice.count({
      where: {
        contract: { tenantId: userId },
        status: { in: [...OPEN_DEBT_INVOICE_STATUSES] },
      },
    });
  },

  async countOtherActiveAdmins(tx: UsersPrivacyTxClient, userId: string): Promise<number> {
    return tx.user.count({
      where: {
        role: 'ADMIN',
        accountStatus: 'ACTIVE',
        id: { not: userId },
      },
    });
  },

  async anonymizeUserRow(
    tx: UsersPrivacyTxClient,
    userId: string,
    email: string,
    phone: string,
    passwordHash: string,
  ): Promise<void> {
    await tx.user.update({
      where: { id: userId },
      data: {
        email,
        phone,
        passwordHash,
        fullName: 'Người dùng đã xóa',
        accountStatus: 'DELETED',
        tokenVersion: { increment: 1 },
        avatarUrl: null,
        avatarCloudinaryPublicId: null,
        dateOfBirth: null,
        address: null,
        idCardNumber: null,
        idCardNumberHash: null,
        idCardIssuedDate: null,
        idCardIssuedPlace: null,
      },
    });
  },

  async deleteEphemeralUserData(tx: UsersPrivacyTxClient, userId: string): Promise<void> {
    await tx.refreshSession.deleteMany({ where: { userId } });
    await tx.passwordResetToken.deleteMany({ where: { userId } });
    await tx.notification.deleteMany({ where: { recipientId: userId } });
    await tx.aiConversation.deleteMany({ where: { userId } });
  },

  async pauseAndScrubRoommateProfile(tx: UsersPrivacyTxClient, userId: string): Promise<void> {
    await tx.roommateProfile.updateMany({
      where: { userId },
      data: {
        status: ROOMMATE_PROFILE_STATUS.PAUSED,
        university: null,
        major: null,
        hometown: null,
        bio: null,
      },
    });
  },

  async archiveLandlordAssets(
    tx: UsersPrivacyTxClient,
    userId: string,
  ): Promise<{ archivedPropertiesCount: number }> {
    const archivedProperties = await tx.property.updateMany({
      where: { landlordId: userId, status: { not: 'ARCHIVED' } },
      data: { status: 'ARCHIVED' },
    });
    await tx.room.updateMany({
      where: { property: { landlordId: userId } },
      data: { visibilityStatus: 'HIDDEN', isArchived: true },
    });
    return { archivedPropertiesCount: archivedProperties.count };
  },

  async findAllUnpurgedKycApplications(tx: UsersPrivacyTxClient, userId: string) {
    return tx.landlordApplication.findMany({
      where: {
        userId,
        documentsDeletedAt: null,
      },
      select: {
        id: true,
        cccdFrontUrl: true,
        cccdBackUrl: true,
        ownershipProofUrl: true,
      },
    });
  },

  async purgeKycApplications(
    tx: UsersPrivacyTxClient,
    appIds: string[],
    deletedAt: Date,
  ): Promise<number> {
    if (appIds.length === 0) return 0;
    const result = await tx.landlordApplication.updateMany({
      where: {
        id: { in: appIds },
        documentsDeletedAt: null,
      },
      data: {
        cccdFrontUrl: '',
        cccdBackUrl: '',
        ownershipProofUrl: '',
        documentsDeletedAt: deletedAt,
      },
    });
    return result.count;
  },
};
