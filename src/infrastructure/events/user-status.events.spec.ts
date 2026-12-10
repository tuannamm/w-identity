import 'reflect-metadata';
import { routingKeyOf } from '@lib-infrastructure/events';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  UserCreatedData,
  UserCreatedEvent,
  UserStatusChangedData,
  UserStatusChangedEvent,
} from './user-status.events';

const options = { whitelist: true, forbidNonWhitelisted: true };

it.each([
  [
    'user.created',
    UserCreatedEvent,
    UserCreatedData,
    { userId: 'u1', status: 'active', entityVersion: 1 },
  ],
  [
    'user.status_changed',
    UserStatusChangedEvent,
    UserStatusChangedData,
    {
      userId: 'u1',
      status: 'disabled',
      previousStatus: 'active',
      entityVersion: 2,
    },
  ],
] as const)('%s accepts exactly its payload', async (key, event, dto, data) => {
  expect(routingKeyOf(event)).toBe(key);
  const check = (value: object) =>
    validate(plainToInstance(dto, value) as object, options);
  expect(await check(data)).toEqual([]);
  expect(await check({ ...data, status: 'locked' })).toHaveLength(1);
  expect(await check({ ...data, extra: 1 })).toHaveLength(1);
});
