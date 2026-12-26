import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';

import { mapRepairTicketDetail } from '../../src/modules/repair-tickets/repair-ticket.mapper';
import type { RepairTicketDetailRow } from '../../src/modules/repair-tickets/repair-ticket.types';

const TICKET_ID = '550e8400-e29b-41d4-a716-446655441101';
const INVOICE_ID = '550e8400-e29b-41d4-a716-446655441102';
const PROPERTY_ID = '550e8400-e29b-41d4-a716-446655441103';
const ROOM_ID = '550e8400-e29b-41d4-a716-446655441104';
const USER_ID = '550e8400-e29b-41d4-a716-446655441105';

function makeDetailRow(billedInvoiceId: string | null): RepairTicketDetailRow {
  return {
    id: TICKET_ID,
    propertyId: PROPERTY_ID,
    roomId: ROOM_ID,
    createdById: USER_ID,
    billedInvoiceId,
    title: 'Hỏng vòi sen phòng tắm',
    description: 'Vòi sen bị rỉ nước liên tục không khóa chặt được',
    priority: 'HIGH',
    status: 'CLOSED',
    resolutionPlan: 'Thay mới cụm vòi sen',
    repairCost: 250000,
    costBearer: 'TENANT',
    scheduledAt: new Date('2026-12-20T02:00:00.000Z'),
    completedAt: new Date('2026-12-21T02:00:00.000Z'),
    closedAt: new Date('2026-12-22T02:00:00.000Z'),
    createdAt: new Date('2026-12-19T02:00:00.000Z'),
    property: { id: PROPERTY_ID, name: 'Nhà trọ Xanh', address: '123 Võ Văn Ngân' },
    room: { id: ROOM_ID, roomCode: 'P101' },
    createdBy: { id: USER_ID, fullName: 'Nguyễn Văn A', avatarUrl: null },
    attachments: [],
  };
}

test('mapRepairTicketDetail trả về billedInvoiceId (UUID hoặc null)', () => {
  const withInvoice = mapRepairTicketDetail(makeDetailRow(INVOICE_ID), []);
  assert.equal(withInvoice.billedInvoiceId, INVOICE_ID);

  const withoutInvoice = mapRepairTicketDetail(makeDetailRow(null), []);
  assert.equal(withoutInvoice.billedInvoiceId, null);
});

test('REPAIR_TICKET_DETAIL_SELECT chọn billedInvoiceId và repair-ticket.service.ts không còn actionUrl chết', () => {
  const repoSource = readFileSync(
    resolve(__dirname, '../../src/modules/repair-tickets/repair-ticket.repository.ts'),
    'utf8',
  );
  const detailSelectMatch = repoSource.match(
    /const REPAIR_TICKET_DETAIL_SELECT\s*=\s*\{([\s\S]*?)\}\s*satisfies\s+Prisma\.RepairTicketSelect/,
  );
  assert.ok(detailSelectMatch, 'Phải tìm thấy khối REPAIR_TICKET_DETAIL_SELECT');
  assert.match(detailSelectMatch[1], /\bbilledInvoiceId:\s*true\b/);

  const serviceSource = readFileSync(
    resolve(__dirname, '../../src/modules/repair-tickets/repair-ticket.service.ts'),
    'utf8',
  );
  assert.doesNotMatch(serviceSource, /\/landlord\/repair-tickets\//);
  const matches = serviceSource.match(/\/landlord\/incidents\?ticketId=\$\{ticket\.id\}/g) ?? [];
  assert.equal(matches.length, 4);
});
