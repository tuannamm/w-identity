import { AdminSeeder, readAdminSeedSettings } from './admin.seeder';

const config = {
  username: 'admin',
  email: 'admin@example.test',
  password: 'Temp-pass-123',
};
const account = (userId: string) => ({
  userId,
  username: 'admin',
  enabled: true,
  emailVerified: false,
});

function fixtures() {
  const identity = {
    findByUsername: jest.fn(
      async () => null as ReturnType<typeof account> | null,
    ),
    create: jest.fn(async () => account('kc-1')),
    setTemporaryPassword: jest.fn(async () => undefined),
  };
  const profiles = {
    findByUserId: jest.fn(async () => null as object | null),
    recordStatus: jest.fn(async () => undefined),
    recordCreated: jest.fn(async () => undefined),
  };
  const seeder = new AdminSeeder(identity as never, profiles as never);
  return { identity, profiles, seeder };
}

describe('readAdminSeedSettings', () => {
  const env = (values: Record<string, string>) => (key: string) => values[key];
  it('is missing without a username', () => {
    expect(readAdminSeedSettings(env({}))).toEqual({ status: 'missing' });
    expect(readAdminSeedSettings(env({ SEED_ADMIN_USERNAME: '  ' }))).toEqual({
      status: 'missing',
    });
  });
  it('reads a complete configuration', () => {
    expect(
      readAdminSeedSettings(
        env({
          SEED_ADMIN_USERNAME: ' admin ',
          SEED_ADMIN_EMAIL: config.email,
          SEED_ADMIN_PASSWORD: config.password,
        }),
      ),
    ).toEqual({ status: 'enabled', config });
  });
  it.each([
    [{ SEED_ADMIN_USERNAME: 'admin' }],
    [
      {
        SEED_ADMIN_USERNAME: 'admin',
        SEED_ADMIN_EMAIL: 'bad',
        SEED_ADMIN_PASSWORD: 'longenough',
      },
    ],
    [
      {
        SEED_ADMIN_USERNAME: 'admin',
        SEED_ADMIN_EMAIL: config.email,
        SEED_ADMIN_PASSWORD: 'ab',
      },
    ],
  ])('reports an invalid configuration %#', (values) => {
    const result = readAdminSeedSettings(env(values));
    expect(result.status).toBe('invalid');
    expect(JSON.stringify(result)).not.toMatch(/longenough/);
  });
});

describe('AdminSeeder', () => {
  it('creates the account and sets a temporary password', async () => {
    const { identity, profiles, seeder } = fixtures();
    expect(await seeder.seed(config)).toEqual({
      userId: 'kc-1',
      created: true,
    });
    expect(identity.create).toHaveBeenCalledWith({
      username: 'admin',
      email: config.email,
    });
    expect(identity.setTemporaryPassword).toHaveBeenCalledWith(
      'kc-1',
      config.password,
    );
    expect(profiles.recordCreated).toHaveBeenCalledWith('kc-1', true, {
      userId: 'kc-1',
      username: 'admin',
      displayName: 'admin',
    });
  });
  it('never resets the password of an existing account', async () => {
    const { identity, seeder } = fixtures();
    identity.findByUsername.mockResolvedValue(account('kc-9'));
    expect(await seeder.seed(config)).toEqual({
      userId: 'kc-9',
      created: false,
    });
    expect(identity.create).not.toHaveBeenCalled();
    expect(identity.setTemporaryPassword).not.toHaveBeenCalled();
  });
  it('creates a missing profile for an existing Keycloak account', async () => {
    const { identity, profiles, seeder } = fixtures();
    identity.findByUsername.mockResolvedValue(account('kc-9'));
    await seeder.seed(config);
    expect(profiles.recordStatus).toHaveBeenCalledWith('kc-9', true, true, {
      userId: 'kc-9',
      username: 'admin',
      displayName: 'admin',
    });
    expect(identity.setTemporaryPassword).not.toHaveBeenCalled();
  });
  it('preserves an existing profile on repeated runs', async () => {
    const { identity, profiles, seeder } = fixtures();
    identity.findByUsername.mockResolvedValue(account('kc-9'));
    profiles.findByUserId.mockResolvedValue({ phoneNumber: '0123456789' });
    await seeder.seed(config);
    await seeder.seed(config);
    expect(profiles.recordStatus).toHaveBeenCalledTimes(2);
    expect(profiles.recordStatus).toHaveBeenLastCalledWith('kc-9', true, true, {
      userId: 'kc-9',
      username: 'admin',
      displayName: 'admin',
    });
    expect(identity.setTemporaryPassword).not.toHaveBeenCalled();
  });
  it('retries a failed profile write without resetting an existing password', async () => {
    const { identity, profiles, seeder } = fixtures();
    identity.findByUsername.mockResolvedValue(account('kc-9'));
    profiles.recordStatus.mockRejectedValueOnce(
      new Error('Profile storage unavailable'),
    );
    await expect(seeder.seed(config)).rejects.toThrow(
      'Profile storage unavailable',
    );
    await expect(seeder.seed(config)).resolves.toEqual({
      userId: 'kc-9',
      created: false,
    });
    expect(identity.setTemporaryPassword).not.toHaveBeenCalled();
    expect(profiles.recordStatus).toHaveBeenCalledTimes(2);
  });
  it('explains a half-finished creation without leaking the password', async () => {
    const { identity, profiles, seeder } = fixtures();
    identity.setTemporaryPassword.mockRejectedValue(new Error(config.password));
    const error = await seeder.seed(config).catch((e: Error) => e);
    expect(error).toMatchObject({
      message: expect.stringContaining('password reset'),
    });
    expect((error as Error).message).not.toContain(config.password);
    expect(profiles.recordCreated).toHaveBeenCalledWith('kc-1', true, {
      userId: 'kc-1',
      username: 'admin',
      displayName: 'admin',
    });
  });
});

it('seed-admin uses the current account name even for an existing profile', async () => {
  const { identity, profiles, seeder } = fixtures();
  identity.findByUsername.mockResolvedValue({
    ...account('kc-9'),
    firstName: ' Admin ',
    lastName: ' User ',
  } as never);
  profiles.findByUserId.mockResolvedValue({ locale: 'vi' });
  await seeder.seed(config);
  expect(profiles.recordStatus).toHaveBeenCalledWith('kc-9', true, true, {
    userId: 'kc-9',
    username: 'admin',
    displayName: 'Admin User',
  });
});
