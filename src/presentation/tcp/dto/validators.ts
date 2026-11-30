import { registerDecorator } from 'class-validator';
import {
  isSafeAvatarUrl,
  isValidTimezone,
  isValidLocaleTag,
} from '../../../domain/policies/profile.policy';

function rule(
  name: string,
  check: (value: unknown) => boolean,
): PropertyDecorator {
  return (target, propertyKey) =>
    registerDecorator({
      name,
      target: target.constructor,
      propertyName: String(propertyKey),
      validator: { validate: check },
    });
}

export const IsSafeAvatarUrl = () =>
  rule('safeAvatarUrl', (v) => typeof v === 'string' && isSafeAvatarUrl(v));

export const IsTimezone = () =>
  rule('timezone', (v) => typeof v === 'string' && isValidTimezone(v));

export const IsLocaleTag = () =>
  rule('localeTag', (v) => typeof v === 'string' && isValidLocaleTag(v));

export const IsLegacyEmail = () =>
  rule(
    'legacyEmail',
    (v) => typeof v === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v),
  );
