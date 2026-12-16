import type { DatabaseConnection } from '@lib-infrastructure/database';
import type { IdentityProviderPort } from '../application/ports/identity-provider.port';
import { ApplicationError } from '../application/errors/application-error';
import { StatusBackfill } from './status-backfill';

function setup(error?: Error) {
  const users = {
    find: jest.fn(() => [{ _id: 'id', keycloakUserId: 'user' }]),
    updateOne: jest.fn(),
  };
  const get = error
    ? jest.fn().mockRejectedValue(error)
    : jest.fn().mockResolvedValue({ enabled: true });
  const backfill = new StatusBackfill(
    { collection: () => users } as unknown as DatabaseConnection,
    { get } as unknown as IdentityProviderPort,
  );
  return { backfill, users, get };
}

it('conditionally fills only a missing status from Keycloak', async () => {
  const { backfill, users, get } = setup();
  await backfill.onModuleInit();
  expect(users.find).toHaveBeenCalledWith({ status: { $exists: false } });
  expect(get).toHaveBeenCalledWith('user');
  expect(users.updateOne).toHaveBeenCalledWith(
    { _id: 'id', status: { $exists: false } },
    { $set: { status: 'active' } },
  );
});

it('skips a deleted Keycloak account and fails startup on dependency errors', async () => {
  const missing = setup(
    new ApplicationError('USER_NOT_FOUND', 'User not found'),
  );
  await missing.backfill.onModuleInit();
  expect(missing.users.updateOne).not.toHaveBeenCalled();
  const unavailable = setup(new Error('Keycloak offline'));
  await expect(unavailable.backfill.onModuleInit()).rejects.toThrow(
    'Keycloak offline',
  );
});
