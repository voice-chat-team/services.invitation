import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InvitationStatus } from 'prisma/generated/enums';
import { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import { InvitationNotificationService } from './invitation-notification.service';

const EXPIRATION_BATCH_SIZE = 100;
const NOTIFICATION_BATCH_SIZE = 10;
const NOTIFICATION_LEASE_MS = 30_000;

@Injectable()
export class InvitationWorker {
  private readonly logger = new Logger(InvitationWorker.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: InvitationNotificationService,
  ) {}

  @Cron(CronExpression.EVERY_MINUTE, { waitForCompletion: true })
  async expireInvitations() {
    const now = new Date();
    const expired = {
      status: InvitationStatus.PENDING,
      expiresAt: { lte: now },
      OR: [
        { responseNextAttemptAt: null },
        { responseNextAttemptAt: { lte: now } },
      ],
    };
    const candidates = await this.prisma.invitation.findMany({
      where: expired,
      orderBy: [{ expiresAt: 'asc' }, { id: 'asc' }],
      select: { id: true },
      take: EXPIRATION_BATCH_SIZE,
    });
    if (candidates.length === 0) return;

    // Условие проверяется снова: между чтением и обновлением мог начаться ответ.
    await this.prisma.invitation.updateMany({
      where: { ...expired, id: { in: candidates.map(({ id }) => id) } },
      data: {
        status: InvitationStatus.EXPIRED,
        acceptanceId: null,
        responseNextAttemptAt: now,
      },
    });
  }

  @Cron(CronExpression.EVERY_5_SECONDS, { waitForCompletion: true })
  async flushNotifications() {
    const now = new Date();
    const due = {
      status: { not: InvitationStatus.PENDING },
      notificationId: { not: null },
      responseNextAttemptAt: { lte: now },
    };
    const candidates = await this.prisma.invitation.findMany({
      where: due,
      orderBy: [{ responseNextAttemptAt: 'asc' }, { id: 'asc' }],
      select: { id: true },
      take: NOTIFICATION_BATCH_SIZE,
    });
    if (candidates.length === 0) return;

    const leaseUntil = new Date(now.getTime() + NOTIFICATION_LEASE_MS);
    const claimed = await this.prisma.invitation.updateManyAndReturn({
      where: { ...due, id: { in: candidates.map(({ id }) => id) } },
      data: { responseNextAttemptAt: leaseUntil },
    });
    const expired = claimed.filter(
      ({ status }) => status === InvitationStatus.EXPIRED,
    );
    const deliveries = claimed
      .filter(({ status }) => status !== InvitationStatus.EXPIRED)
      .map((invitation) =>
        this.deliver([invitation.id], leaseUntil, () =>
          this.notifications.updateResponse(invitation),
        ),
      );

    if (expired.length > 0) {
      deliveries.push(
        this.deliver(
          expired.map(({ id }) => id),
          leaseUntil,
          () => this.notifications.updateExpired(expired),
        ),
      );
    }
    await Promise.all(deliveries);
  }

  private async deliver(
    ids: string[],
    leaseUntil: Date,
    send: () => Promise<void>,
  ) {
    try {
      await send();
      await this.prisma.invitation.updateMany({
        where: { id: { in: ids }, responseNextAttemptAt: leaseUntil },
        data: { responseNextAttemptAt: null },
      });
    } catch (error) {
      this.logger.warn(
        `Не удалось обновить уведомления приглашений: ${ids.join(', ')}`,
        error,
      );
    }
  }
}
