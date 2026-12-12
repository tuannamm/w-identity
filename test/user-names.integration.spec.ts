import { randomUUID } from 'node:crypto';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import {
  DatabaseModule,
  getDatabaseConnectionToken,
} from '@lib-infrastructure/database';
import { UserRepository } from '../src/infrastructure/persistence/mongoose/user/user.repository';
import { createTestIndexes } from '@lib-infrastructure/jest-preset/test-infra';
import { profileEventImports } from './profile-events.fixture';
import { IDENTITY_TEST_INDEXES } from './index-specs';

describe('users names on Mongo rs0', () => {
  let app;
  let connection;
  let repository: UserRepository;
  let model;
  let users;
  beforeAll(async () => {
    class TestModule {}
    Module({
      imports: [
        ...profileEventImports,
        DatabaseModule.forRoot({
          uri: process.env.IDENTITY_TEST_MONGO_URI,
          dbName: `identity_names_${randomUUID().replaceAll('-', '')}`,
        }),
        DatabaseModule.forFeature([UserRepository]),
      ],
    })(TestModule);
    app = await NestFactory.createApplicationContext(TestModule, {
      logger: false,
      abortOnError: false,
    });
    connection = app.get(getDatabaseConnectionToken());
    await createTestIndexes(connection, IDENTITY_TEST_INDEXES);
    repository = app.get(UserRepository);
    model = connection.models.users;
    users = connection.collection('users');
    expect((await connection.db.admin().command({ hello: 1 })).setName).toBe(
      'rs0',
    );
  });
  beforeEach(async () => {
    await users.deleteMany({});
  });
  afterAll(async () => {
    if (connection) await connection.dropDatabase();
    if (app) await app.close();
  });

  it('requires names for new records and retains the unique Keycloak id index', async () => {
    await expect(
      model.create({ keycloakUserId: 'invalid' }),
    ).rejects.toMatchObject({
      errors: { username: expect.anything(), displayName: expect.anything() },
    });
    await repository.update(
      'valid',
      { locale: 'vi' },
      { username: 'valid', displayName: 'Valid User' },
    );
    await expect(
      model.create({
        keycloakUserId: 'valid',
        username: 'other',
        displayName: 'Other',
      }),
    ).rejects.toMatchObject({ code: 11000 });
    const result = await repository.findByUserId('valid');
    expect(result).not.toHaveProperty('username');
    expect(result).not.toHaveProperty('displayName');
  });
});
