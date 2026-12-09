import { CqrsModule } from '@nestjs/cqrs';
import { EventPublishModule } from '@lib-infrastructure/events';
import { UserProfileUpdatedEvent } from '../src/infrastructure/events/user-profile-updated.event';

// Use the real publisher and Mongo outbox; integration tests need no broker.
export const profileEventImports = [
  CqrsModule.forRoot(),
  EventPublishModule.forRoot(),
  EventPublishModule.forFeature([UserProfileUpdatedEvent]),
];
