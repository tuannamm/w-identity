import 'reflect-metadata';
import { routingKeyOf } from '@lib-infrastructure/events';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  EnableUserResultData,
  EnableUserResultEvent,
} from './user-status-result.events';

it.each([
  {
    ok: true,
    enabled: false,
    skipped: 'AMBIGUOUS_PENDING',
    reason: 'AMBIGUOUS_PENDING',
  },
  { ok: true, enabled: false, reason: 'FORWARD_NOT_STARTED' },
  { ok: true, enabled: true, reason: 'FORWARD_CHANGED' },
])('preserves the cancellation result contract: %j', async (data) => {
  const dto = plainToInstance(
    EnableUserResultData,
    JSON.parse(JSON.stringify(data)),
  );
  expect(
    await validate(dto, { whitelist: true, forbidNonWhitelisted: true }),
  ).toEqual([]);
  expect(dto).toEqual(data);
  expect(routingKeyOf(EnableUserResultEvent)).toBe(
    'identity.enable_user_result',
  );
});

it.each([{ enabled: 'false' }, { skipped: true }, { reason: 1 }])(
  'rejects invalid cancellation fields: %j',
  async (fields) => {
    expect(
      await validate(
        plainToInstance(EnableUserResultData, { ok: true, ...fields }),
        { whitelist: true, forbidNonWhitelisted: true },
      ),
    ).toHaveLength(1);
  },
);
