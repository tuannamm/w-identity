import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createTestIndexes } from '@lib-infrastructure/jest-preset/test-infra';
import { profileEventImports } from './profile-events.fixture';
import { IDENTITY_TEST_INDEXES } from './index-specs';
const { Module } = require('@nestjs/common');
const { NestFactory } = require('@nestjs/core');
const {
  DatabaseModule,
  getDatabaseConnectionToken,
} = require('@lib-infrastructure/database');
const {
  UserRepository,
} = require('../src/infrastructure/persistence/mongoose/user/user.repository.ts');
export async function verifyMongoRepository() {
  const previousServiceName = process.env.SERVICE_NAME;
  if (!process.env.SERVICE_NAME?.trim()) {
    process.env.SERVICE_NAME = 'w-identity';
  }
  const dbName = `identity_test_${randomUUID().replaceAll('-', '')}`;
  class ProfileTestModule {}
  Module({
    imports: [
      ...profileEventImports,
      DatabaseModule.forRoot({
        uri:
          process.env.IDENTITY_TEST_MONGO_URI ??
          'mongodb://admin:admin123@localhost:27017/?authSource=admin',
        dbName,
        serverSelectionTimeoutMS: 2000,
      }),
      DatabaseModule.forFeature([UserRepository]),
    ],
  })(ProfileTestModule);
  try {
    const app = await NestFactory.createApplicationContext(ProfileTestModule, {
      logger: false,
      abortOnError: false,
    });
    const connection = app.get(getDatabaseConnectionToken());
    await createTestIndexes(connection, IDENTITY_TEST_INDEXES);
    const repository = app.get(UserRepository);
    try {
      const profiles = await Promise.all(
        Array.from({ length: 20 }, () =>
          repository.update(
            'concurrent',
            { locale: 'vi' },
            { username: 'concurrent', displayName: 'Concurrent User' },
          ),
        ),
      );
      assert.equal(await repository.count({ keycloakUserId: 'concurrent' }), 1);
      const created = await connection
        .collection('users')
        .findOne({ keycloakUserId: 'concurrent' });
      assert.equal(created.profileVersion, 1);
      const outbox = connection.collection('event_outbox');
      assert.equal(await outbox.countDocuments({}), 1);
      assert.deepEqual((await outbox.findOne({}))?.envelope.data, {
        userId: 'concurrent',
        username: 'concurrent',
        displayName: 'Concurrent User',
        profileVersion: 1,
      });
      assert.ok(
        profiles.every((p) => p.userId === 'concurrent' && !('_id' in p)),
      );
      const updated = await repository.update(
        'concurrent',
        {
          locale: 'vi',
          timezone: 'Asia/Ho_Chi_Minh',
        },
        { username: 'concurrent', displayName: 'Renamed User' },
      );
      assert.equal(updated.locale, 'vi');
      const raw = await connection
        .collection('users')
        .findOne({ keycloakUserId: 'concurrent' });
      assert.equal(raw.username, 'concurrent');
      assert.equal(raw.displayName, 'Renamed User');
      assert.equal(raw.profileVersion, 2);
      assert.equal(await outbox.countDocuments({}), 2);
      assert.deepEqual(
        (await outbox.findOne({ 'envelope.data.displayName': 'Renamed User' }))
          .envelope.data,
        {
          userId: 'concurrent',
          username: 'concurrent',
          displayName: 'Renamed User',
          profileVersion: 2,
        },
      );
      assert.equal('username' in updated, false);
      assert.equal('displayName' in updated, false);
      assert.equal('profileVersion' in updated, false);
      assert.equal(
        (await repository.findByUserId('concurrent')).timezone,
        'Asia/Ho_Chi_Minh',
      );
      console.log(
        'PASS MongoDB: unique index, 20 concurrent upserts, profile persistence and public mapping',
      );
    } finally {
      await connection.dropDatabase();
      await app.close();
    }
    await assert.rejects(
      repository.update(
        'offline',
        { locale: 'vi' },
        { username: 'offline', displayName: 'offline' },
      ),
      {
        code: 'DEPENDENCY_UNAVAILABLE',
      },
    );
    console.log(
      'PASS MongoDB: unavailable storage produces a sanitized application error',
    );
  } finally {
    if (previousServiceName === undefined) delete process.env.SERVICE_NAME;
    else process.env.SERVICE_NAME = previousServiceName;
  }
}
