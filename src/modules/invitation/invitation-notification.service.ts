import { Injectable } from '@nestjs/common';
import { RpcException } from '@nestjs/microservices';
import { RpcStatus } from '@voice-chat/common';
import { NotificationType } from '@voice-chat/contracts';
import type { Invitation } from '@voice-chat/contracts/gen/ts/invitation';
import { InvitationStatus } from 'prisma/generated/enums';
import type { InvitationModel } from 'prisma/generated/models';
import { GuildClientGrpc } from '../guild/guild.grpc';
import { NotificationClientGrpc } from '../notification/notification.grpc';
import { UserClientGrpc } from '../user/user.grpc';
import { EXPIRED_INVITATION_MESSAGE, mapInvitation } from './invitation.mapper';

@Injectable()
export class InvitationNotificationService {
  constructor(
    private readonly client: NotificationClientGrpc,
    private readonly guildClient: GuildClientGrpc,
    private readonly userClient: UserClientGrpc,
  ) {}

  async sendInvitation(payload: Invitation, guildName: string) {
    const { receiverId, senderId } = payload;
    const senderName = payload.senderInfo?.username ?? 'Неизвестный';
    const { notification } = await this.client.call('sendNotification', {
      channel: `personal:#${receiverId}:notifications`,
      receiverId,
      senderId,
      notificationType: NotificationType.NEW_INVITE_TO_GUILD,
      notificationPayload: JSON.stringify({
        message: `Пользователь ${senderName} приглашает вас вступить на сервер - ${guildName}`,
        payload,
      }),
    });
    return notification?.id;
  }

  async updateResponse(invitation: InvitationModel) {
    const { notificationId, guildId, senderId, receiverId, status } =
      invitation;
    if (!notificationId) return;

    const [profiles, { guild }] = await Promise.all([
      this.userClient.getProfiles([senderId, receiverId]),
      this.guildClient.call('getGuildById', { guildId }),
    ]);

    const payload = mapInvitation(invitation, profiles);
    const senderName = payload.senderInfo?.username ?? 'Неизвестный';
    const guildName = guild?.name ? ` - ${guild.name}` : '';
    const message =
      status === InvitationStatus.ACCEPTED
        ? `Вы приняли приглашение от пользователя ${senderName} на сервер${guildName}`
        : `Вы отклонили приглашение пользователя ${senderName} на сервер${guildName}`;

    await this.client.call('updateNotificationPayload', {
      notificationId,
      notificationPayload: JSON.stringify({ message, payload }),
    });
  }

  async updateExpired(invitations: readonly InvitationModel[]) {
    const notifications = invitations.flatMap((invitation) =>
      invitation.notificationId
        ? [
            {
              notificationId: invitation.notificationId,
              notificationPayload: JSON.stringify({
                message: EXPIRED_INVITATION_MESSAGE,
                payload: mapInvitation(invitation),
              }),
            },
          ]
        : [],
    );
    if (notifications.length === 0) return;

    const { status } = await this.client.call('expireInvitationNotifications', {
      notifications,
    });
    if (!status) {
      throw new RpcException({
        code: RpcStatus.UNAVAILABLE,
        details: 'Не удалось обновить уведомления истёкших приглашений',
      });
    }
  }
}
