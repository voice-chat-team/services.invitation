import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { Interval } from '@nestjs/schedule';
import { InvitationService } from './invitation.service';

@Injectable()
export class InvitationResponseWorker implements OnApplicationBootstrap {
  private readonly logger = new Logger(InvitationResponseWorker.name);
  private running = false;

  constructor(private readonly invitations: InvitationService) {}

  onApplicationBootstrap() {
    void this.processResponses();
  }

  @Interval(5_000)
  async processResponses() {
    if (this.running) return;
    this.running = true;
    try {
      await this.invitations.processPendingResponses();
    } catch (error) {
      this.logger.error('Не удалось обработать ответы на приглашения', error);
    } finally {
      this.running = false;
    }
  }
}
