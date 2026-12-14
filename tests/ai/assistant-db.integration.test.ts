import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import {
  AUDIT_ACTION,
  AUDIT_ENTITY_TYPE,
  COMPLAINT_REASON_CODE,
  COMPLAINT_STATUS,
} from '../../src/common/constants/admin-complaint.constants';
import {
  INVOICE_STATUS,
  INVOICE_TYPE,
} from '../../src/common/constants/billing.constants';
import {
  CONTRACT_STATUS,
  LANDLORD_APPLICATION_STATUS,
  REPAIR_TICKET_PRIORITY,
  REPAIR_TICKET_STATUS,
} from '../../src/common/constants/phase3-status';
import { prisma } from '../../src/infrastructure/database/prisma';
import { AssistantRepository } from '../../src/modules/ai/assistant.repository';

export function evaluateAiTestDbGuard(
  testDbUrl = process.env.RENTMATE_AI_TEST_DATABASE_URL?.trim(),
  databaseUrl = process.env.DATABASE_URL?.trim(),
): { ok: boolean; fatal: boolean; reason: string } {
  if (databaseUrl && /(?:_dev|rentmate_dev)(?:\?|$|\/)/i.test(databaseUrl)) {
    return {
      ok: false,
      fatal: true,
      reason: 'DATABASE_URL đang trỏ tới DB phát triển (_dev/rentmate_dev). Bị chặn tuyệt đối.',
    };
  }
  if (testDbUrl && /(?:_dev|rentmate_dev)(?:\?|$|\/)/i.test(testDbUrl)) {
    return {
      ok: false,
      fatal: true,
      reason: 'RENTMATE_AI_TEST_DATABASE_URL đang trỏ tới DB phát triển (_dev/rentmate_dev). Bị chặn tuyệt đối.',
    };
  }
  if (!testDbUrl || !databaseUrl) {
    return {
      ok: false,
      fatal: false,
      reason: 'RENTMATE_AI_TEST_DATABASE_URL hoặc DATABASE_URL chưa được cấu hình.',
    };
  }
  if (testDbUrl !== databaseUrl) {
    return {
      ok: false,
      fatal: true,
      reason: 'RENTMATE_AI_TEST_DATABASE_URL không khớp DATABASE_URL.',
    };
  }
  if (!/_test(?:\?|$)/i.test(testDbUrl)) {
    return {
      ok: false,
      fatal: true,
      reason: 'URL cơ sở dữ liệu kiểm thử phải kết thúc bằng *_test.',
    };
  }
  return { ok: true, fatal: false, reason: 'OK' };
}

describe('AI Assistant DB Guard Unit Check (Negative Guards)', () => {
  test('từ chối env chưa set, URL trỏ rentmate_dev/_dev và URL lệch nhau; chấp nhận *_test khớp nhau', () => {
    const unset = evaluateAiTestDbGuard('', '');
    assert.equal(unset.ok, false);
    assert.equal(unset.fatal, false);

    const devBoth = evaluateAiTestDbGuard(
      'postgresql://postgres:pass@localhost:5432/rentmate_dev',
      'postgresql://postgres:pass@localhost:5432/rentmate_dev',
    );
    assert.equal(devBoth.ok, false);
    assert.equal(devBoth.fatal, true);

    const devDatabaseOnly = evaluateAiTestDbGuard(
      'postgresql://postgres:pass@localhost:5432/rentmate_test',
      'postgresql://postgres:pass@localhost:5432/rentmate_dev',
    );
    assert.equal(devDatabaseOnly.ok, false);
    assert.equal(devDatabaseOnly.fatal, true);

    const mismatched = evaluateAiTestDbGuard(
      'postgresql://postgres:pass@localhost:5432/rentmate_test',
      'postgresql://postgres:pass@localhost:5432/other_test',
    );
    assert.equal(mismatched.ok, false);
    assert.equal(mismatched.fatal, true);

    const nonTest = evaluateAiTestDbGuard(
      'postgresql://postgres:pass@localhost:5432/rentmate_staging',
      'postgresql://postgres:pass@localhost:5432/rentmate_staging',
    );
    assert.equal(nonTest.ok, false);
    assert.equal(nonTest.fatal, true);

    const valid = evaluateAiTestDbGuard(
      'postgresql://postgres:pass@localhost:5432/rentmate_test?schema=public',
      'postgresql://postgres:pass@localhost:5432/rentmate_test?schema=public',
    );
    assert.equal(valid.ok, true);
    assert.equal(valid.fatal, false);
  });
});

describe('AI Assistant Live PostgreSQL 3-Role Isolation Integration Tests', () => {
  let dbReady = false;
  const suffix = `${Date.now()}-${Math.floor(Math.random() * 100000)}`;
  const ids = {
    landlordA: randomUUID(),
    landlordB: randomUUID(),
    admin: randomUUID(),
    tenantPrimary: randomUUID(),
    tenantResidentActive: randomUUID(),
    tenantResidentLeft: randomUUID(),
    tenantOther: randomUUID(),
    propA: randomUUID(),
    propB: randomUUID(),
    roomA1: randomUUID(),
    roomA2: randomUUID(),
    roomB1: randomUUID(),
    roomTerm: randomUUID(),
    contractA1: randomUUID(),
    contractA2: randomUUID(),
    contractTerm: randomUUID(),
    contractDraftHold: randomUUID(),
    invoiceA1: randomUUID(),
    invoiceA1Draft: randomUUID(),
    invoiceA2: randomUUID(),
    ticketRoomA1: randomUUID(),
    ticketCommonA: randomUUID(),
    ticketRoomA2: randomUUID(),
    ticketTermB: randomUUID(),
    appPending: randomUUID(),
    appApproved: randomUUID(),
    complaintOpen: randomUUID(),
    complaintResolved: randomUUID(),
    auditOpen: randomUUID(),
    auditResolved: randomUUID(),
  };

  const makePhone = (seed: number) => `09${String(10000000 + ((Date.now() + seed) % 89999999))}`;

  async function cleanupSeededData(): Promise<void> {
    await prisma.auditLog.deleteMany({
      where: { id: { in: [ids.auditOpen, ids.auditResolved] } },
    });
    await prisma.complaint.deleteMany({
      where: { id: { in: [ids.complaintOpen, ids.complaintResolved] } },
    });
    await prisma.repairTicket.deleteMany({
      where: {
        id: {
          in: [ids.ticketRoomA1, ids.ticketCommonA, ids.ticketRoomA2, ids.ticketTermB],
        },
      },
    });
    await prisma.invoice.deleteMany({
      where: { id: { in: [ids.invoiceA1, ids.invoiceA1Draft, ids.invoiceA2] } },
    });
    await prisma.contractResident.deleteMany({
      where: {
        contractId: {
          in: [ids.contractA1, ids.contractA2, ids.contractTerm, ids.contractDraftHold],
        },
      },
    });
    await prisma.contract.deleteMany({
      where: {
        id: {
          in: [ids.contractA1, ids.contractA2, ids.contractTerm, ids.contractDraftHold],
        },
      },
    });
    await prisma.room.deleteMany({
      where: { id: { in: [ids.roomA1, ids.roomA2, ids.roomB1, ids.roomTerm] } },
    });
    await prisma.property.deleteMany({
      where: { id: { in: [ids.propA, ids.propB] } },
    });
    await prisma.landlordApplication.deleteMany({
      where: { id: { in: [ids.appPending, ids.appApproved] } },
    });
    await prisma.user.deleteMany({
      where: {
        id: {
          in: [
            ids.landlordA,
            ids.landlordB,
            ids.admin,
            ids.tenantPrimary,
            ids.tenantResidentActive,
            ids.tenantResidentLeft,
            ids.tenantOther,
          ],
        },
      },
    });
  }

  before(async () => {
    const guard = evaluateAiTestDbGuard();
    if (guard.fatal) {
      assert.fail(guard.reason);
    }
    if (!guard.ok) {
      return;
    }

    await prisma.$queryRaw`SELECT 1`;
    dbReady = true;

    await prisma.user.createMany({
      data: [
        {
          id: ids.landlordA,
          fullName: 'AI Test Landlord A',
          email: `ai-ll-a-${suffix}@rentmate.test`,
          phone: makePhone(1),
          passwordHash: 'secret-hash-ll-a',
          role: 'LANDLORD',
          accountStatus: 'ACTIVE',
          idCardNumber: '079200000001',
        },
        {
          id: ids.landlordB,
          fullName: 'AI Test Landlord B',
          email: `ai-ll-b-${suffix}@rentmate.test`,
          phone: makePhone(2),
          passwordHash: 'secret-hash-ll-b',
          role: 'LANDLORD',
          accountStatus: 'ACTIVE',
          idCardNumber: '079200000002',
        },
        {
          id: ids.admin,
          fullName: 'AI Test Admin',
          email: `ai-admin-${suffix}@rentmate.test`,
          phone: makePhone(3),
          passwordHash: 'secret-hash-admin',
          role: 'ADMIN',
          accountStatus: 'ACTIVE',
        },
        {
          id: ids.tenantPrimary,
          fullName: 'AI Tenant Primary',
          email: `ai-t1-${suffix}@rentmate.test`,
          phone: makePhone(4),
          passwordHash: 'secret-hash-t1',
          role: 'TENANT',
          accountStatus: 'ACTIVE',
          idCardNumber: '079200000004',
        },
        {
          id: ids.tenantResidentActive,
          fullName: 'AI Resident Active',
          email: `ai-t2-${suffix}@rentmate.test`,
          phone: makePhone(5),
          passwordHash: 'secret-hash-t2',
          role: 'TENANT',
          accountStatus: 'ACTIVE',
          idCardNumber: '079200000005',
        },
        {
          id: ids.tenantResidentLeft,
          fullName: 'AI Resident Left',
          email: `ai-t3-${suffix}@rentmate.test`,
          phone: makePhone(6),
          passwordHash: 'secret-hash-t3',
          role: 'TENANT',
          accountStatus: 'ACTIVE',
          idCardNumber: '079200000006',
        },
        {
          id: ids.tenantOther,
          fullName: 'AI Tenant Other',
          email: `ai-t4-${suffix}@rentmate.test`,
          phone: makePhone(7),
          passwordHash: 'secret-hash-t4',
          role: 'TENANT',
          accountStatus: 'ACTIVE',
          idCardNumber: '079200000007',
        },
      ],
    });

    await prisma.property.createMany({
      data: [
        {
          id: ids.propA,
          landlordId: ids.landlordA,
          name: `AI Prop A ${suffix}`,
          address: '100 Võ Văn Ngân, Thủ Đức, TP.HCM',
          status: 'ACTIVE',
        },
        {
          id: ids.propB,
          landlordId: ids.landlordB,
          name: `AI Prop B ${suffix}`,
          address: '200 Kha Vạn Cân, Thủ Đức, TP.HCM',
          status: 'ACTIVE',
        },
      ],
    });

    await prisma.room.createMany({
      data: [
        {
          id: ids.roomA1,
          propertyId: ids.propA,
          roomCode: 'AI-A1',
          areaM2: 24,
          maxOccupants: 2,
          monthlyRent: 3500000,
          depositRequired: 3500000,
          electricityRate: 3500,
          waterRate: 15000,
          occupancyStatus: 'RENTED',
          visibilityStatus: 'VISIBLE',
        },
        {
          id: ids.roomA2,
          propertyId: ids.propA,
          roomCode: 'AI-A2',
          areaM2: 22,
          maxOccupants: 2,
          monthlyRent: 3200000,
          depositRequired: 3200000,
          electricityRate: 3500,
          waterRate: 15000,
          occupancyStatus: 'RENTED',
          visibilityStatus: 'VISIBLE',
        },
        {
          id: ids.roomB1,
          propertyId: ids.propB,
          roomCode: 'AI-B1',
          areaM2: 25,
          maxOccupants: 2,
          monthlyRent: 4000000,
          depositRequired: 4000000,
          electricityRate: 3500,
          waterRate: 15000,
          occupancyStatus: 'VACANT',
          visibilityStatus: 'VISIBLE',
        },
        {
          id: ids.roomTerm,
          propertyId: ids.propB,
          roomCode: 'AI-TERM',
          areaM2: 20,
          maxOccupants: 2,
          monthlyRent: 2800000,
          depositRequired: 2800000,
          electricityRate: 3500,
          waterRate: 15000,
          occupancyStatus: 'VACANT',
          visibilityStatus: 'HIDDEN',
        },
      ],
    });

    await prisma.contract.createMany({
      data: [
        {
          id: ids.contractA1,
          roomId: ids.roomA1,
          tenantId: ids.tenantPrimary,
          startDate: new Date('2026-01-01'),
          endDate: new Date('2026-12-31'),
          status: CONTRACT_STATUS.ACTIVE,
          rentSnapshot: 3500000,
          depositSnapshot: 3500000,
          electricityRate: 3500,
          waterRate: 15000,
          activatedAt: new Date('2026-01-01T00:00:00.000Z'),
        },
        {
          id: ids.contractA2,
          roomId: ids.roomA2,
          tenantId: ids.tenantOther,
          startDate: new Date('2026-02-01'),
          endDate: new Date('2026-12-31'),
          status: CONTRACT_STATUS.ACTIVE,
          rentSnapshot: 3200000,
          depositSnapshot: 3200000,
          electricityRate: 3500,
          waterRate: 15000,
          activatedAt: new Date('2026-02-01T00:00:00.000Z'),
        },
        {
          id: ids.contractTerm,
          roomId: ids.roomTerm,
          tenantId: ids.tenantResidentLeft,
          startDate: new Date('2024-01-01'),
          endDate: new Date('2024-12-31'),
          status: CONTRACT_STATUS.TERMINATED,
          rentSnapshot: 2800000,
          depositSnapshot: 2800000,
          electricityRate: 3500,
          waterRate: 15000,
          activatedAt: new Date('2024-01-01T00:00:00.000Z'),
        },
        {
          id: ids.contractDraftHold,
          roomId: ids.roomB1,
          tenantId: ids.tenantPrimary,
          startDate: new Date('2027-01-01'),
          endDate: new Date('2027-12-31'),
          status: CONTRACT_STATUS.DRAFT,
          rentSnapshot: 4000000,
          depositSnapshot: 4000000,
          electricityRate: 3500,
          waterRate: 15000,
          activatedAt: null,
        },
      ],
    });

    await prisma.contractResident.createMany({
      data: [
        {
          contractId: ids.contractA1,
          userId: ids.tenantResidentActive,
          leftAt: null,
        },
        {
          contractId: ids.contractA1,
          userId: ids.tenantResidentLeft,
          leftAt: new Date('2026-06-01T00:00:00.000Z'),
        },
      ],
    });

    await prisma.invoice.createMany({
      data: [
        {
          id: ids.invoiceA1,
          contractId: ids.contractA1,
          invoiceType: INVOICE_TYPE.MONTHLY,
          billingMonth: new Date('2026-12-01'),
          status: INVOICE_STATUS.ISSUED,
          baseAmount: 3500000,
          totalAmount: 3800000,
        },
        {
          id: ids.invoiceA1Draft,
          contractId: ids.contractA1,
          invoiceType: INVOICE_TYPE.MONTHLY,
          billingMonth: new Date('2027-01-01'),
          status: INVOICE_STATUS.DRAFT,
          baseAmount: 3500000,
          totalAmount: 3500000,
        },
        {
          id: ids.invoiceA2,
          contractId: ids.contractA2,
          invoiceType: INVOICE_TYPE.MONTHLY,
          billingMonth: new Date('2026-12-01'),
          status: INVOICE_STATUS.ISSUED,
          baseAmount: 3200000,
          totalAmount: 3400000,
        },
      ],
    });

    await prisma.repairTicket.createMany({
      data: [
        {
          id: ids.ticketRoomA1,
          propertyId: ids.propA,
          roomId: ids.roomA1,
          createdById: ids.tenantPrimary,
          title: `Hỏng vòi nước A1 ${suffix}`,
          description: 'Vòi nước rỉ',
          priority: REPAIR_TICKET_PRIORITY.MEDIUM,
          status: REPAIR_TICKET_STATUS.OPEN,
        },
        {
          id: ids.ticketCommonA,
          propertyId: ids.propA,
          roomId: null,
          createdById: ids.landlordA,
          title: `Hỏng đèn hành lang A ${suffix}`,
          description: 'Khu vực chung tầng 2',
          priority: REPAIR_TICKET_PRIORITY.HIGH,
          status: REPAIR_TICKET_STATUS.OPEN,
        },
        {
          id: ids.ticketRoomA2,
          propertyId: ids.propA,
          roomId: ids.roomA2,
          createdById: ids.tenantOther,
          title: `Hỏng máy lạnh A2 ${suffix}`,
          description: 'Phòng riêng A2',
          priority: REPAIR_TICKET_PRIORITY.LOW,
          status: REPAIR_TICKET_STATUS.OPEN,
        },
        {
          id: ids.ticketTermB,
          propertyId: ids.propB,
          roomId: ids.roomTerm,
          createdById: ids.landlordB,
          title: `Sự cố phòng đã thanh lý ${suffix}`,
          description: 'Phòng đã TERMINATED',
          priority: REPAIR_TICKET_PRIORITY.LOW,
          status: REPAIR_TICKET_STATUS.OPEN,
        },
      ],
    });

    await prisma.landlordApplication.createMany({
      data: [
        {
          id: ids.appPending,
          userId: ids.tenantOther,
          cccdFrontUrl: 'https://example.com/front-pending.jpg',
          cccdBackUrl: 'https://example.com/back-pending.jpg',
          ownershipProofUrl: 'https://example.com/proof-pending.jpg',
          status: LANDLORD_APPLICATION_STATUS.PENDING,
        },
        {
          id: ids.appApproved,
          userId: ids.landlordA,
          cccdFrontUrl: 'https://example.com/front-approved.jpg',
          cccdBackUrl: 'https://example.com/back-approved.jpg',
          ownershipProofUrl: 'https://example.com/proof-approved.jpg',
          status: LANDLORD_APPLICATION_STATUS.APPROVED,
        },
      ],
    });

    await prisma.complaint.createMany({
      data: [
        {
          id: ids.complaintOpen,
          reporterId: ids.tenantPrimary,
          targetRoomId: ids.roomA1,
          contractId: ids.contractA1,
          subject: `Khiếu nại mở ${suffix}`,
          reason: COMPLAINT_REASON_CODE.ILLEGAL_PRICE_CHANGE,
          status: COMPLAINT_STATUS.SUBMITTED,
        },
        {
          id: ids.complaintResolved,
          reporterId: ids.tenantOther,
          targetRoomId: ids.roomA2,
          contractId: ids.contractA2,
          subject: `Khiếu nại đã đóng ${suffix}`,
          reason: COMPLAINT_REASON_CODE.OTHER,
          status: COMPLAINT_STATUS.RESOLVED,
        },
      ],
    });

    await prisma.auditLog.createMany({
      data: [
        {
          id: ids.auditOpen,
          actorId: ids.admin,
          entityType: AUDIT_ENTITY_TYPE.COMPLAINT,
          entityId: ids.complaintOpen,
          action: AUDIT_ACTION.COMPLAINT_SUBMITTED,
          oldData: {
            phone: '0912345678',
            address: '100 Võ Văn Ngân, Thủ Đức',
            note: 'SĐT 0987654321 CCCD 079200012345',
          },
          newData: {
            email: 'leaked-in-audit@rentmate.test',
            status: 'SUBMITTED',
          },
        },
        {
          id: ids.auditResolved,
          actorId: ids.admin,
          entityType: AUDIT_ENTITY_TYPE.COMPLAINT,
          entityId: ids.complaintResolved,
          action: AUDIT_ACTION.COMPLAINT_RESOLVED,
          oldData: { status: 'INVESTIGATING' },
          newData: { status: 'RESOLVED' },
        },
      ],
    });
  });

  after(async () => {
    if (dbReady) {
      try {
        await cleanupSeededData();
      } finally {
        await prisma.$disconnect();
      }
    }
  });

  test('TENANT (Chủ HĐ & Resident leftAt IS NULL) thấy đúng HĐ/hóa đơn/sự cố phòng + khu chung, chặn Resident cũ và phòng riêng khác', async (t) => {
    if (!dbReady) {
      t.skip('PostgreSQL test DB is not enabled');
      return;
    }

    const primaryContracts = await AssistantRepository.fetchTenantContext(
      ids.tenantPrimary,
      'CONTRACT_LIFECYCLE',
      { CONTRACT_LIFECYCLE: 15 },
    );
    const primaryBilling = await AssistantRepository.fetchTenantContext(
      ids.tenantPrimary,
      'BILLING_INVOICE',
      { BILLING_INVOICE: 15 },
    );
    const primaryRepairs = await AssistantRepository.fetchTenantContext(
      ids.tenantPrimary,
      'REPAIR_COMPLAINT',
      { REPAIR_COMPLAINT: 15 },
    );

    assert.ok(primaryContracts.some((r) => r.type === 'CONTRACT' && r.id === ids.contractA1));
    assert.equal(primaryContracts.some((r) => r.id === ids.contractA2), false);
    const contractRecords = primaryContracts.filter((r) => r.type === 'CONTRACT');
    assert.equal(contractRecords[0]?.id, ids.contractA1);
    assert.ok(primaryBilling.some((r) => r.type === 'INVOICE' && r.id === ids.invoiceA1));
    assert.equal(primaryBilling.some((r) => r.id === ids.invoiceA1Draft), false);
    assert.equal(primaryBilling.some((r) => r.id === ids.invoiceA2), false);
    assert.ok(primaryRepairs.some((r) => r.type === 'REPAIR_TICKET' && r.id === ids.ticketRoomA1));
    assert.ok(primaryRepairs.some((r) => r.type === 'REPAIR_TICKET' && r.id === ids.ticketCommonA));
    assert.equal(primaryRepairs.some((r) => r.id === ids.ticketRoomA2), false);
    assert.equal(primaryRepairs.some((r) => r.type === 'AUDIT_LOG'), false);

    // Resident đang ở (leftAt IS NULL) thấy cùng hợp đồng, hóa đơn và sự cố phòng + khu chung
    const activeResidentContracts = await AssistantRepository.fetchTenantContext(
      ids.tenantResidentActive,
      'CONTRACT_LIFECYCLE',
      { CONTRACT_LIFECYCLE: 15 },
    );
    const activeResidentRepairs = await AssistantRepository.fetchTenantContext(
      ids.tenantResidentActive,
      'REPAIR_COMPLAINT',
      { REPAIR_COMPLAINT: 15 },
    );
    assert.ok(activeResidentContracts.some((r) => r.type === 'CONTRACT' && r.id === ids.contractA1));
    assert.ok(activeResidentRepairs.some((r) => r.type === 'REPAIR_TICKET' && r.id === ids.ticketRoomA1));
    assert.ok(activeResidentRepairs.some((r) => r.type === 'REPAIR_TICKET' && r.id === ids.ticketCommonA));
    assert.equal(activeResidentRepairs.some((r) => r.id === ids.ticketRoomA2), false);

    // Resident đã rời (leftAt !== null) không thấy hợp đồng A1 hay sự cố phòng A1 / khu chung A / phòng TERMINATED
    const leftResidentContracts = await AssistantRepository.fetchTenantContext(
      ids.tenantResidentLeft,
      'CONTRACT_LIFECYCLE',
      { CONTRACT_LIFECYCLE: 15 },
    );
    const leftResidentRepairs = await AssistantRepository.fetchTenantContext(
      ids.tenantResidentLeft,
      'REPAIR_COMPLAINT',
      { REPAIR_COMPLAINT: 15 },
    );
    assert.equal(leftResidentContracts.some((r) => r.id === ids.contractA1), false);
    assert.equal(leftResidentRepairs.some((r) => r.id === ids.ticketRoomA1), false);
    assert.equal(leftResidentRepairs.some((r) => r.id === ids.ticketCommonA), false);
    assert.equal(leftResidentRepairs.some((r) => r.id === ids.ticketTermB), false);
  });

  test('LANDLORD chỉ thấy khu trọ/phòng/hóa đơn/sự cố của chính mình, không rò dữ liệu landlord khác', async (t) => {
    if (!dbReady) {
      t.skip('PostgreSQL test DB is not enabled');
      return;
    }

    const landlordAContext = await AssistantRepository.fetchLandlordContext(
      ids.landlordA,
      'GENERAL',
      { GENERAL: 15 },
    );
    const landlordARepairs = await AssistantRepository.fetchLandlordContext(
      ids.landlordA,
      'REPAIR_TICKET',
      { REPAIR_TICKET: 15 },
    );

    assert.ok(landlordAContext.some((r) => r.type === 'PROPERTY' && r.id === ids.propA));
    assert.equal(landlordAContext.some((r) => r.id === ids.propB), false);
    assert.equal(landlordAContext.some((r) => r.id === ids.roomB1), false);
    assert.equal(landlordARepairs.some((r) => r.id === ids.ticketTermB), false);
    assert.equal(landlordAContext.some((r) => r.type === 'AUDIT_LOG'), false);
  });

  test('ADMIN chỉ thấy PENDING LandlordApplication, mở Complaint & AuditLog của đúng khiếu nại mở (đã che PII JsonB)', async (t) => {
    if (!dbReady) {
      t.skip('PostgreSQL test DB is not enabled');
      return;
    }

    const approvals = await AssistantRepository.fetchAdminContext('LANDLORD_APPROVAL', {
      LANDLORD_APPROVAL: 15,
    });
    assert.ok(approvals.some((r) => r.type === 'LANDLORD_APPLICATION' && r.id === ids.appPending));
    assert.equal(approvals.some((r) => r.id === ids.appApproved), false);

    const audits = await AssistantRepository.fetchAdminContext('COMPLAINT_AUDIT', {
      COMPLAINT_AUDIT: 15,
    });
    assert.ok(audits.some((r) => r.type === 'COMPLAINT' && r.id === ids.complaintOpen));
    assert.equal(audits.some((r) => r.id === ids.complaintResolved), false);
    const openAudit = audits.find((r) => r.type === 'AUDIT_LOG' && r.id === ids.auditOpen);
    assert.ok(openAudit);
    assert.equal(audits.some((r) => r.id === ids.auditResolved), false);

    const serializedAudit = JSON.stringify(openAudit.data);
    assert.equal(serializedAudit.includes('0912345678'), false);
    assert.equal(serializedAudit.includes('0987654321'), false);
    assert.equal(serializedAudit.includes('079200012345'), false);
    assert.equal(serializedAudit.includes('leaked-in-audit@rentmate.test'), false);
    assert.ok(serializedAudit.includes('100 Võ Văn Ngân, Thủ Đức'));

    const allContextJson = JSON.stringify([...approvals, ...audits]);
    assert.equal(allContextJson.includes('passwordHash'), false);
    assert.equal(allContextJson.includes('idCardNumber'), false);
    assert.equal(allContextJson.includes('secret-hash-'), false);
  });
});
