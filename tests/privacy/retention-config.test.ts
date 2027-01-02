import assert from 'node:assert/strict';
import test from 'node:test';

import { getRetentionConfig } from '../../src/config/env';

test('getRetentionConfig returns defaults when environment is empty', () => {
  const cfg = getRetentionConfig({});

  assert.deepEqual(cfg, {
    policyVersion: '2026-12-v1',
    kycRejectedRetentionDays: 7,
    authArtifactRetentionDays: 7,
    aiMessageRetentionDays: 90,
    retentionIntervalMs: 86_400_000,
  });
});

test('getRetentionConfig accepts valid overrides including KYC_REJECTED_RETENTION_DAYS=0', () => {
  const cfg = getRetentionConfig({
    POLICY_VERSION: '  2027-01-v2  ',
    KYC_REJECTED_RETENTION_DAYS: '0',
    AUTH_ARTIFACT_RETENTION_DAYS: '14',
    AI_MESSAGE_RETENTION_DAYS: '30',
    RETENTION_JOB_INTERVAL_MS: '3600000',
  });

  assert.deepEqual(cfg, {
    policyVersion: '2027-01-v2',
    kycRejectedRetentionDays: 0,
    authArtifactRetentionDays: 14,
    aiMessageRetentionDays: 30,
    retentionIntervalMs: 3_600_000,
  });
});

test('getRetentionConfig falls back to defaults for negative, NaN, empty, or below-min values', () => {
  const cfg = getRetentionConfig({
    POLICY_VERSION: '   ',
    KYC_REJECTED_RETENTION_DAYS: '-1',
    AUTH_ARTIFACT_RETENTION_DAYS: '0',
    AI_MESSAGE_RETENTION_DAYS: 'not-a-number',
    RETENTION_JOB_INTERVAL_MS: '',
  });

  assert.deepEqual(cfg, {
    policyVersion: '2026-12-v1',
    kycRejectedRetentionDays: 7,
    authArtifactRetentionDays: 7,
    aiMessageRetentionDays: 90,
    retentionIntervalMs: 86_400_000,
  });
});

test('getRetentionConfig floors positive decimal numeric overrides matching getAiConfig', () => {
  const cfg = getRetentionConfig({
    KYC_REJECTED_RETENTION_DAYS: '0.9',
    AUTH_ARTIFACT_RETENTION_DAYS: '1.9',
    AI_MESSAGE_RETENTION_DAYS: '45.7',
    RETENTION_JOB_INTERVAL_MS: '1000.8',
  });

  assert.deepEqual(cfg, {
    policyVersion: '2026-12-v1',
    kycRejectedRetentionDays: 0,
    authArtifactRetentionDays: 1,
    aiMessageRetentionDays: 45,
    retentionIntervalMs: 1000,
  });
});

test('getRetentionConfig treats below-1 decimal as invalid when min is 1', () => {
  const cfg = getRetentionConfig({
    AUTH_ARTIFACT_RETENTION_DAYS: '0.9',
    AI_MESSAGE_RETENTION_DAYS: '0.5',
    RETENTION_JOB_INTERVAL_MS: '0.1',
  });

  assert.equal(cfg.authArtifactRetentionDays, 7);
  assert.equal(cfg.aiMessageRetentionDays, 90);
  assert.equal(cfg.retentionIntervalMs, 86_400_000);
});

test('getRetentionConfig rejects whitespace-only POLICY_VERSION and numeric strings', () => {
  const cfg = getRetentionConfig({
    POLICY_VERSION: '\t \n',
    KYC_REJECTED_RETENTION_DAYS: '   ',
    AUTH_ARTIFACT_RETENTION_DAYS: '\t',
    AI_MESSAGE_RETENTION_DAYS: 'Infinity',
    RETENTION_JOB_INTERVAL_MS: '-Infinity',
  });

  assert.deepEqual(cfg, {
    policyVersion: '2026-12-v1',
    kycRejectedRetentionDays: 7,
    authArtifactRetentionDays: 7,
    aiMessageRetentionDays: 90,
    retentionIntervalMs: 86_400_000,
  });
});
