import { CqrsModule } from '@nestjs/cqrs';
import { EventPublishModule } from '@lib-infrastructure/events';
import { UserProfileUpdatedEvent } from '../src/infrastructure/events/user-profile-updated.event';
import {
  UserCreatedEvent,
  UserPasswordResetEvent,
  UserStatusChangedEvent,
} from '../src/infrastructure/events/user-status.events';

// Use the real publisher and Mongo outbox; integration tests need no broker.
export const profileEventImports = [
  CqrsModule.forRoot(),
  EventPublishModule.forRoot(),
  EventPublishModule.forFeature([
    UserProfileUpdatedEvent,
    UserCreatedEvent,
    UserPasswordResetEvent,
    UserStatusChangedEvent,
  ]),
];
