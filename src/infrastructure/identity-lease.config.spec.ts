import { Test } from '@nestjs/testing';
import {
  getDatabaseConnectionToken,
  UnitOfWork,
} from '@lib-infrastructure/database';
import {
  IDENTITY_LEASE_MARGIN_MS,
  IDENTITY_LEASE_MS,
  resolveIdentityLeaseMs,
} from './identity-lease.config';
import { OperationReceipts } from './operation-receipts';

it('defaults to seven minutes, beyond the stack server timeout, client timeout, and margin', () => {
  expect(resolveIdentityLeaseMs({})).toBe(420_000);
  expect(IDENTITY_LEASE_MS).toBeGreaterThan(
    300_000 + 3000 + IDENTITY_LEASE_MARGIN_MS,
  );
});

it('accepts a configured lease and configured server/client timeouts', () => {
  expect(
    resolveIdentityLeaseMs({
      IDENTITY_OPERATION_LEASE_MS: '700000',
      KEYCLOAK_TRANSACTION_TIMEOUT_MS: '600000',
      KEYCLOAK_TIMEOUT_MS: '60000',
    }),
  ).toBe(700_000);
});

it.each(['0', '-1', '1.5', '', 'NaN', 'Infinity', '9007199254740992'])(
  'rejects an invalid configured duration: %s',
  (value) => {
    for (const key of [
      'IDENTITY_OPERATION_LEASE_MS',
      'KEYCLOAK_TRANSACTION_TIMEOUT_MS',
      'KEYCLOAK_TIMEOUT_MS',
    ])
      expect(() => resolveIdentityLeaseMs({ [key]: value })).toThrow(
        `${key} must be a positive integer`,
      );
  },
);

it.each(['300000', '333000'])(
  'rejects a lease at or below the required timeout bound: %s',
  (value) => {
    expect(() =>
      resolveIdentityLeaseMs({ IDENTITY_OPERATION_LEASE_MS: value }),
    ).toThrow('must exceed');
  },
);

it('rejects a longer server timeout unless the lease increases with it', () => {
  expect(() =>
    resolveIdentityLeaseMs({ KEYCLOAK_TRANSACTION_TIMEOUT_MS: '600000' }),
  ).toThrow('must exceed');
});

it('fails Nest startup when the lease is too short', async () => {
  const previous = process.env.IDENTITY_OPERATION_LEASE_MS;
  process.env.IDENTITY_OPERATION_LEASE_MS = '300000';
  const app = await Test.createTestingModule({
    providers: [
      OperationReceipts,
      { provide: getDatabaseConnectionToken(), useValue: {} },
      { provide: UnitOfWork, useValue: {} },
    ],
  }).compile();
  try {
    await expect(app.init()).rejects.toThrow(
      'IDENTITY_OPERATION_LEASE_MS must exceed',
    );
  } finally {
    await app.close();
    if (previous === undefined) delete process.env.IDENTITY_OPERATION_LEASE_MS;
    else process.env.IDENTITY_OPERATION_LEASE_MS = previous;
  }
});
