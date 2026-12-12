import type { TestIndexSpec } from '@lib-infrastructure/jest-preset/test-infra';

/**
 * Indexes this service's suites rely on (unique, query-plan). The service creates none at runtime;
 * production gets them from w-index-generator, so tests create them in their own setup.
 */
export const IDENTITY_TEST_INDEXES: readonly TestIndexSpec[] = [
  {
    collection: 'users',
    keys: {
      keycloakUserId: 1
    },
    options: {
      unique: true
    }
  }
];
