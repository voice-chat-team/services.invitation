import { Module } from '@nestjs/common';
import { InvitationService } from './invitation.service';
import { InvitationController } from './invitation.controller';
import { InvitationExpirationWorker } from './invitation-expiration.worker';
import { InvitationResponseWorker } from './invitation-response.worker';

@Module({
  controllers: [InvitationController],
  providers: [
    InvitationService,
    InvitationExpirationWorker,
    InvitationResponseWorker,
  ],
})
export class InvitationModule {}
