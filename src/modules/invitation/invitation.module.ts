import { Module } from '@nestjs/common';
import { InvitationService } from './invitation.service';
import { InvitationController } from './invitation.controller';
import { InvitationNotificationService } from './invitation-notification.service';
import { InvitationWorker } from './invitation.worker';

@Module({
  controllers: [InvitationController],
  providers: [
    InvitationService,
    InvitationNotificationService,
    InvitationWorker,
  ],
})
export class InvitationModule {}
