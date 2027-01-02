import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, test } from 'node:test';
import { Prisma } from '@prisma/client';
import { ApiError } from '../../src/common/errors/api-error';
import { prisma } from '../../src/infrastructure/database/prisma';
import { ViewingAppointmentRepository } from '../../src/modules/viewing-appointments/viewing-appointment.repository';
import { ViewingAppointmentService } from '../../src/modules/viewing-appointments/viewing-appointment.service';

const MIGRATION_PATH = path.resolve(
  __dirname,
  '../../prisma/migrations/20270102100000_add_viewing_pending_unique_and_hot_indexes/migration.sql',
);
const SCHEMA_PATH = path.resolve(__dirname, '../../prisma/schema.prisma');

const PARTIAL_UNIQUE_INDEX = 'uq_viewing_appointments_pending_tenant_room';

const HOT_INDEXES: Array<{ name: string; model: string; schemaDecl: RegExp; sqlDecl: RegExp }> = [
  {
    name: 'idx_contract_residents_user_left',
    model: 'ContractResident',
    schemaDecl: /@@index\(\[userId,\s*leftAt\],\s*map:\s*"idx_contract_residents_user_left"\)/,
    sqlDecl: /CREATE\s+INDEX\s+IF\s+NOT\s+EXISTS\s+"idx_contract_residents_user_left"\s+ON\s+"contract_residents"\s*\("user_id",\s*"left_at"\)/i,
  },
  {
    name: 'idx_contracts_tenant_status',
    model: 'Contract',
    schemaDecl: /@@index\(\[tenantId,\s*status\],\s*map:\s*"idx_contracts_tenant_status"\)/,
    sqlDecl: /CREATE\s+INDEX\s+IF\s+NOT\s+EXISTS\s+"idx_contracts_tenant_status"\s+ON\s+"contracts"\s*\("tenant_id",\s*"status"\)/i,
  },
  {
    name: 'idx_contracts_room_status',
    model: 'Contract',
    schemaDecl: /@@index\(\[roomId,\s*status\],\s*map:\s*"idx_contracts_room_status"\)/,
    sqlDecl: /CREATE\s+INDEX\s+IF\s+NOT\s+EXISTS\s+"idx_contracts_room_status"\s+ON\s+"contracts"\s*\("room_id",\s*"status"\)/i,
  },
  {
    name: 'idx_rooms_prop_occ_vis_arch',
    model: 'Room',
    schemaDecl: /@@index\(\[propertyId,\s*occupancyStatus,\s*visibilityStatus,\s*isArchived\],\s*map:\s*"idx_rooms_prop_occ_vis_arch"\)/,
    sqlDecl: /CREATE\s+INDEX\s+IF\s+NOT\s+EXISTS\s+"idx_rooms_prop_occ_vis_arch"\s+ON\s+"rooms"\s*\("property_id",\s*"occupancy_status",\s*"visibility_status",\s*"is_archived"\)/i,
  },
  {
    name: 'idx_properties_landlord_status',
    model: 'Property',
    schemaDecl: /@@index\(\[landlordId,\s*status\],\s*map:\s*"idx_properties_landlord_status"\)/,
    sqlDecl: /CREATE\s+INDEX\s+IF\s+NOT\s+EXISTS\s+"idx_properties_landlord_status"\s+ON\s+"properties"\s*\("landlord_id",\s*"status"\)/i,
  },
  {
    name: 'idx_viewing_appts_tenant_status',
    model: 'ViewingAppointment',
    schemaDecl: /@@index\(\[tenantId,\s*status\],\s*map:\s*"idx_viewing_appts_tenant_status"\)/,
    sqlDecl: /CREATE\s+INDEX\s+IF\s+NOT\s+EXISTS\s+"idx_viewing_appts_tenant_status"\s+ON\s+"viewing_appointments"\s*\("tenant_id",\s*"status"\)/i,
  },
  {
    name: 'idx_deposit_receipts_contract_status',
    model: 'DepositReceipt',
    schemaDecl: /@@index\(\[contractId,\s*status\],\s*map:\s*"idx_deposit_receipts_contract_status"\)/,
    sqlDecl: /CREATE\s+INDEX\s+IF\s+NOT\s+EXISTS\s+"idx_deposit_receipts_contract_status"\s+ON\s+"deposit_receipts"\s*\("contract_id",\s*"status"\)/i,
  },
  {
    name: 'idx_inv_pay_proofs_inv_status',
    model: 'InvoicePaymentProof',
    schemaDecl: /@@index\(\[invoiceId,\s*status\],\s*map:\s*"idx_inv_pay_proofs_inv_status"\)/,
    sqlDecl: /CREATE\s+INDEX\s+IF\s+NOT\s+EXISTS\s+"idx_inv_pay_proofs_inv_status"\s+ON\s+"invoice_payment_proofs"\s*\("invoice_id",\s*"status"\)/i,
  },
  {
    name: 'idx_renewal_requests_contract_status',
    model: 'RenewalRequest',
    schemaDecl: /@@index\(\[contractId,\s*status\],\s*map:\s*"idx_renewal_requests_contract_status"\)/,
    sqlDecl: /CREATE\s+INDEX\s+IF\s+NOT\s+EXISTS\s+"idx_renewal_requests_contract_status"\s+ON\s+"renewal_requests"\s*\("contract_id",\s*"status"\)/i,
  },
  {
    name: 'idx_termination_notices_contract_status',
    model: 'TerminationNotice',
    schemaDecl: /@@index\(\[contractId,\s*status\],\s*map:\s*"idx_termination_notices_contract_status"\)/,
    sqlDecl: /CREATE\s+INDEX\s+IF\s+NOT\s+EXISTS\s+"idx_termination_notices_contract_status"\s+ON\s+"termination_notices"\s*\("contract_id",\s*"status"\)/i,
  },
  {
    name: 'idx_repair_tickets_room_status_bearer',
    model: 'RepairTicket',
    schemaDecl: /@@index\(\[roomId,\s*status,\s*costBearer\],\s*map:\s*"idx_repair_tickets_room_status_bearer"\)/,
    sqlDecl: /CREATE\s+INDEX\s+IF\s+NOT\s+EXISTS\s+"idx_repair_tickets_room_status_bearer"\s+ON\s+"repair_tickets"\s*\("room_id",\s*"status",\s*"cost_bearer"\)/i,
  },
  {
    name: 'idx_invoices_adjusts_invoice_id',
    model: 'Invoice',
    schemaDecl: /@@index\(\[adjustsInvoiceId\],\s*map:\s*"idx_invoices_adjusts_invoice_id"\)/,
    sqlDecl: /CREATE\s+INDEX\s+IF\s+NOT\s+EXISTS\s+"idx_invoices_adjusts_invoice_id"\s+ON\s+"invoices"\s*\("adjusts_invoice_id"\)/i,
  },
  {
    name: 'idx_rm_conn_sender_status',
    model: 'RoommateConnection',
    schemaDecl: /@@index\(\[senderProfileId,\s*status\],\s*map:\s*"idx_rm_conn_sender_status"\)/,
    sqlDecl: /CREATE\s+INDEX\s+IF\s+NOT\s+EXISTS\s+"idx_rm_conn_sender_status"\s+ON\s+"roommate_connections"\s*\("sender_profile_id",\s*"status"\)/i,
  },
  {
    name: 'idx_rm_conn_receiver_status',
    model: 'RoommateConnection',
    schemaDecl: /@@index\(\[receiverProfileId,\s*status\],\s*map:\s*"idx_rm_conn_receiver_status"\)/,
    sqlDecl: /CREATE\s+INDEX\s+IF\s+NOT\s+EXISTS\s+"idx_rm_conn_receiver_status"\s+ON\s+"roommate_connections"\s*\("receiver_profile_id",\s*"status"\)/i,
  },
  {
    name: 'idx_landlord_apps_user_status',
    model: 'LandlordApplication',
    schemaDecl: /@@index\(\[userId,\s*status\],\s*map:\s*"idx_landlord_apps_user_status"\)/,
    sqlDecl: /CREATE\s+INDEX\s+IF\s+NOT\s+EXISTS\s+"idx_landlord_apps_user_status"\s+ON\s+"landlord_applications"\s*\("user_id",\s*"status"\)/i,
  },
];

function extractModelBlock(schema: string, modelName: string): string {
  const startMatch = new RegExp(`^model\\s+${modelName}\\s*\\{`, 'm').exec(schema);
  assert.ok(startMatch, `Expected model ${modelName} block in schema.prisma`);
  const startIdx = startMatch.index;
  let depth = 0;
  for (let i = startIdx + startMatch[0].length - 1; i < schema.length; i += 1) {
    const ch = schema[i];
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        return schema.slice(startIdx, i + 1);
      }
    }
  }
  assert.fail(`Unclosed model ${modelName} block in schema.prisma`);
}

const undo: Array<() => void> = [];
afterEach(() => {
  while (undo.length) undo.pop()!();
});

function stub(delegate: any, name: string, implementation: (...args: any[]) => any) {
  const original = delegate[name];
  delegate[name] = implementation;
  undo.push(() => {
    delegate[name] = original;
  });
}

function setupCreateAppointmentPreconditions(tenantId: string, landlordId: string, roomId: string, propertyId: string) {
  stub(prisma.user, 'findUnique', async () => ({ id: tenantId, phone: '0901234567' }));
  stub(ViewingAppointmentRepository, 'validateRoomPublicEligibility', async () => ({
    id: roomId,
    roomCode: 'P.202',
    property: { id: propertyId, name: 'Khu trọ Hạnh Phúc', landlordId },
  }));
  stub(ViewingAppointmentRepository, 'hasPendingAppointmentForRoom', async () => false);
}

test('migration.sql dedupes pending viewing duplicates before creating partial unique index and 15 hot indexes', () => {
  const sql = fs.readFileSync(MIGRATION_PATH, 'utf8');

  const rowNumberIdx = sql.indexOf('ROW_NUMBER()');
  const updateIdx = sql.indexOf('UPDATE "viewing_appointments"');
  const statusFilterIdx = sql.indexOf(`WHERE "status" = 'PENDING'`);
  const tenantNotNullIdx = sql.indexOf(`AND "tenant_id" IS NOT NULL`);
  const uniqueIdxPos = sql.indexOf(`CREATE UNIQUE INDEX IF NOT EXISTS "${PARTIAL_UNIQUE_INDEX}"`);

  assert.ok(rowNumberIdx >= 0, 'Expected ROW_NUMBER() dedupe CTE');
  assert.ok(updateIdx > rowNumberIdx, 'Expected UPDATE viewing_appointments after ROW_NUMBER() CTE');
  assert.ok(statusFilterIdx > rowNumberIdx && statusFilterIdx < updateIdx, 'Expected PENDING filter inside dedupe CTE');
  assert.ok(tenantNotNullIdx > statusFilterIdx && tenantNotNullIdx < updateIdx, 'Expected tenant_id IS NOT NULL filter inside dedupe CTE');
  assert.ok(uniqueIdxPos > updateIdx, 'Expected dedupe UPDATE strictly before partial unique index creation');

  const cteSql = sql.slice(rowNumberIdx, updateIdx);
  const partitionByIdx = cteSql.indexOf('PARTITION BY "tenant_id", "room_id"');
  const orderByIdx = cteSql.indexOf('ORDER BY "created_at" DESC, "id" DESC');
  assert.ok(partitionByIdx >= 0, 'Expected PARTITION BY "tenant_id", "room_id" inside dedupe CTE');
  assert.ok(orderByIdx > partitionByIdx, 'Expected ORDER BY "created_at" DESC, "id" DESC after PARTITION BY in dedupe CTE');

  const updateSql = sql.slice(updateIdx, uniqueIdxPos);
  assert.match(updateSql, /SET\s+"status"\s*=\s*'CANCELLED'/, `Expected SET "status" = 'CANCELLED' in dedupe UPDATE`);
  assert.ok(
    updateSql.includes(`COALESCE(va."cancellation_reason", 'Tự động hủy do trùng lịch xem phòng đang chờ')`),
    'Expected COALESCE cancellation_reason fallback in dedupe UPDATE',
  );
  assert.ok(updateSql.includes('AND rp.rn > 1'), 'Expected AND rp.rn > 1 guard in dedupe UPDATE');

  assert.match(
    sql,
    /CREATE\s+UNIQUE\s+INDEX\s+IF\s+NOT\s+EXISTS\s+"uq_viewing_appointments_pending_tenant_room"\s+ON\s+"viewing_appointments"\s*\("tenant_id",\s*"room_id"\)\s+WHERE\s+"status"\s*=\s*'PENDING'\s+AND\s+"tenant_id"\s+IS\s+NOT\s+NULL\s*;/i,
  );
  assert.equal(sql.includes('uq_contracts_renewed_from_id'), false);

  const allIndexNames = [PARTIAL_UNIQUE_INDEX, ...HOT_INDEXES.map((entry) => entry.name)];
  for (const name of allIndexNames) {
    assert.ok(Buffer.byteLength(name, 'utf8') <= 63, `Index name exceeds 63 bytes: ${name}`);
    assert.match(
      sql,
      new RegExp(`CREATE\\s+(?:UNIQUE\\s+)?INDEX\\s+IF\\s+NOT\\s+EXISTS\\s+"${name}"`, 'i'),
      `Missing IF NOT EXISTS index declaration for ${name}`,
    );
  }

  for (const entry of HOT_INDEXES) {
    assert.match(sql, entry.sqlDecl, `SQL index declaration mismatch for ${entry.name}`);
  }
});

test('schema.prisma declares all 15 hot @@index entries and omits @@unique for partial viewing index', () => {
  const schema = fs.readFileSync(SCHEMA_PATH, 'utf8');

  for (const entry of HOT_INDEXES) {
    const modelBlock = extractModelBlock(schema, entry.model);
    assert.match(
      modelBlock,
      entry.schemaDecl,
      `Missing @@index mapping for ${entry.name} inside model ${entry.model} in schema.prisma`,
    );
  }

  assert.equal(
    /^[^\n]*@@unique\([^\n]*uq_viewing_appointments_pending_tenant_room/m.test(schema),
    false,
    'Partial unique index must NOT be declared as @@unique in schema.prisma',
  );
});

test('ViewingAppointmentService.createAppointment maps Prisma P2002 to 409 DUPLICATE_APPOINTMENT', async () => {
  const tenantId = '550e8400-e29b-41d4-a716-446655440003';
  const landlordId = '550e8400-e29b-41d4-a716-446655440001';
  const roomId = '550e8400-e29b-41d4-a716-446655440010';
  const propertyId = '550e8400-e29b-41d4-a716-446655440011';

  setupCreateAppointmentPreconditions(tenantId, landlordId, roomId, propertyId);
  stub(prisma, '$transaction', async () => {
    throw new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
      code: 'P2002',
      clientVersion: '6.19.3',
    });
  });

  await assert.rejects(
    () =>
      ViewingAppointmentService.createAppointment(tenantId, {
        roomId,
        proposedSlots: ['2026-12-01T09:00:00Z'],
        contactPhone: '0901234567',
      }),
    (error: unknown) =>
      error instanceof ApiError &&
      error.statusCode === 409 &&
      error.code === 'DUPLICATE_APPOINTMENT' &&
      error.message === 'Bạn đã có một lịch hẹn xem phòng đang chờ xử lý cho phòng trọ này',
  );

  stub(prisma, '$transaction', async () => {
    throw { code: 'P2002' };
  });

  await assert.rejects(
    () =>
      ViewingAppointmentService.createAppointment(tenantId, {
        roomId,
        proposedSlots: ['2026-12-01T09:00:00Z'],
        contactPhone: '0901234567',
      }),
    (error: unknown) =>
      error instanceof ApiError &&
      error.statusCode === 409 &&
      error.code === 'DUPLICATE_APPOINTMENT' &&
      error.message === 'Bạn đã có một lịch hẹn xem phòng đang chờ xử lý cho phòng trọ này',
  );
});

test('ViewingAppointmentService.createAppointment rethrows unrelated errors unchanged', async () => {
  const tenantId = '550e8400-e29b-41d4-a716-446655440003';
  const landlordId = '550e8400-e29b-41d4-a716-446655440001';
  const roomId = '550e8400-e29b-41d4-a716-446655440010';
  const propertyId = '550e8400-e29b-41d4-a716-446655440011';

  setupCreateAppointmentPreconditions(tenantId, landlordId, roomId, propertyId);

  const genericError = new Error('db down');
  stub(prisma, '$transaction', async () => {
    throw genericError;
  });
  await assert.rejects(
    () =>
      ViewingAppointmentService.createAppointment(tenantId, {
        roomId,
        proposedSlots: ['2026-12-01T09:00:00Z'],
        contactPhone: '0901234567',
      }),
    (error: unknown) => error === genericError,
  );

  const notFoundError = new Prisma.PrismaClientKnownRequestError('Record not found', {
    code: 'P2025',
    clientVersion: '6.19.3',
  });
  stub(prisma, '$transaction', async () => {
    throw notFoundError;
  });
  await assert.rejects(
    () =>
      ViewingAppointmentService.createAppointment(tenantId, {
        roomId,
        proposedSlots: ['2026-12-01T09:00:00Z'],
        contactPhone: '0901234567',
      }),
    (error: unknown) => error === notFoundError,
  );
});
