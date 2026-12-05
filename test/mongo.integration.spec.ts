import { test } from '@jest/globals';
import { verifyMongoRepository } from './mongo-repository.fixture';

test(
  'MongoDB concurrent upserts, persistence and offline errors',
  verifyMongoRepository,
  30_000,
);
