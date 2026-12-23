import { Injectable, Logger } from '@nestjs/common';
import { RpcException } from '@nestjs/microservices';
import { assertGuildPermission, RpcStatus } from '@voice-chat/common';
import { Permission } from '@voice-chat/contracts';
import type {
  AcceptInvitationRequest,
  CreateInvitationRequest,
  GetInvitationsRequest,
  Invitation,
} from '@voice-chat/contracts/gen/ts/invitation';
import { randomUUID } from 'node:crypto';
import { InvitationStatus } from 'prisma/generated/enums';
import type { InvitationModel } from 'prisma/generated/models';
import { PrismaService } from 'src/infrastructure/prisma/prisma.service';
import { GuildClientGrpc } from '../guild/guild.grpc';
import { UserClientGrpc } from '../user/user.grpc';
import { EXPIRED_INVITATION_MESSAGE, mapInvitation } from './invitation.mapper';
import { InvitationNotificationService } from './invitation-notification.service';
import { getRpcError, toRpcException } from './invitation-rpc-error';

type ResponseStatus =
  typeof InvitationStatus.ACCEPTED | typeof InvitationStatus.DECLINED;

type AcceptanceClaim = {
  id: string;
  guildId: string;
  userId: string;
  acceptanceId: string;
  responseNextAttemptAt: Date;
};

const INVITATION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const ACCEPTANCE_LEASE_MS = 30_000;

@Injectable()
export class InvitationService {
  private readonly logger = new Logger(InvitationService.name);

  constructor(
    private readonly userClient: UserClientGrpc,
    private readonly guildClient: GuildClientGrpc,
    private readonly notifications: InvitationNotificationService,
    private readonly prisma: PrismaService,
  ) {}

  async createInvitation(
    request: CreateInvitationRequest,
  ): Promise<Invitation> {
    let invitationId: string | undefined;
    try {
      const { guildId, senderId, invitedRole } = request;
      const receiverId = await this.resolveReceiverId(request);
      const { memberInfo } = await this.guildClient.call('getMemberById', {
        guildId,
        userId: senderId,
      });
      assertGuildPermission(
        memberInfo,
        Permission.INVITE_MEMBERS,
        'У вас нет права приглашать участников на этот сервер',
      );
      await this.assertReceiverNotMember(guildId, receiverId);

      const { guild } = await this.guildClient.call('getGuildById', {
        guildId,
      });
      if (!guild) {
        throw new RpcException({
          code: RpcStatus.NOT_FOUND,
          details: 'Такой сервер не существует',
        });
      }

      const invitation = await this.createPendingInvitation({
        guildId,
        receiverId,
        senderId,
        invitedRole,
      });
      invitationId = invitation.id;
      const profiles = await this.userClient.getProfiles([
        senderId,
        receiverId,
      ]);
      const payload = mapInvitation(invitation, profiles);
      const notificationId = await this.notifications.sendInvitation(
        payload,
        guild.name,
      );
      await this.prisma.invitation.update({
        where: { id: invitation.id },
        data: { notificationId },
      });
      return payload;
    } catch (error) {
      if (invitationId) {
        await this.prisma.invitation
          .deleteMany({
            where: {
              id: invitationId,
              status: InvitationStatus.PENDING,
              acceptanceId: null,
            },
          })
          .catch((cleanupError: unknown) =>
            this.logger.error(
              'Не удалось удалить неотправленное приглашение',
              cleanupError,
            ),
          );
      }
      throw toRpcException(error, {
        code: RpcStatus.INVALID_ARGUMENT,
        details: 'Не удалось отправить приглашение',
      });
    }
  }

  async getUserInvitations(
    request: GetInvitationsRequest,
  ): Promise<Invitation[]> {
    const { guildId, receiverId, senderId } = request;
    const invitations = await this.prisma.invitation.findMany({
      where: { guildId, receiverId, senderId },
    });
    if (invitations.length === 0) return [];

    const profiles = await this.userClient.getProfiles(
      invitations.flatMap((invitation) => [
        invitation.receiverId,
        invitation.senderId,
      ]),
    );
    return invitations.map((invitation) => mapInvitation(invitation, profiles));
  }

  async respondToInvitation(
    request: AcceptInvitationRequest,
    status: ResponseStatus,
  ) {
    try {
      const claim = await this.saveResponse(request, status);
      if (claim) await this.joinGuild(claim);
    } catch (error) {
      throw toRpcException(error, {
        code: RpcStatus.INTERNAL,
        details: 'Ошибка при обновлении статуса приглашения',
      });
    }
  }

  private async resolveReceiverId(request: CreateInvitationRequest) {
    const { receiverId, receiverUsername, senderId } = request;
    if (!receiverId && !receiverUsername) {
      throw new RpcException({
        code: RpcStatus.INVALID_ARGUMENT,
        details: 'Не указан получатель приглашения',
      });
    }

    const { user } = await this.userClient.call(
      'getUser',
      receiverId ? { userId: receiverId } : { username: receiverUsername },
    );
    if (!user) {
      throw new RpcException({
        code: RpcStatus.NOT_FOUND,
        details: 'Пользователь не найден',
      });
    }
    if (user.id === senderId) {
      throw new RpcException({
        code: RpcStatus.INVALID_ARGUMENT,
        details: 'Нельзя пригласить самого себя',
      });
    }
    return user.id;
  }

  private async assertReceiverNotMember(guildId: string, userId: string) {
    const member = await this.guildClient
      .call('getMemberById', { guildId, userId })
      .catch((error: unknown) => {
        if (getRpcError(error)?.code === RpcStatus.NOT_FOUND) return undefined;
        throw error;
      });
    if (member?.memberInfo) {
      throw new RpcException({
        code: RpcStatus.NOT_FOUND,
        details: 'Пользователь уже является участником сервера',
      });
    }
  }

  private createPendingInvitation(
    data: Pick<
      InvitationModel,
      'guildId' | 'receiverId' | 'senderId' | 'invitedRole'
    >,
  ) {
    const { guildId, receiverId } = data;
    const lockKey = JSON.stringify([guildId, receiverId]);
    return this.prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`;
        const now = new Date();
        const existing = await tx.invitation.findFirst({
          where: {
            guildId,
            receiverId,
            status: InvitationStatus.PENDING,
            OR: [
              { expiresAt: { gt: now } },
              { responseNextAttemptAt: { gt: now } },
            ],
          },
          select: { id: true },
        });
        if (existing) {
          throw new RpcException({
            code: RpcStatus.ALREADY_EXISTS,
            details:
              'Пользователю уже отправлено действующее приглашение на этот сервер',
          });
        }
        return tx.invitation.create({
          data: {
            ...data,
            expiresAt: new Date(now.getTime() + INVITATION_TTL_MS),
          },
        });
      },
      { isolationLevel: 'ReadCommitted' },
    );
  }

  private saveResponse(
    { invitationId, userId }: AcceptInvitationRequest,
    status: ResponseStatus,
  ): Promise<AcceptanceClaim | undefined> {
    return this.prisma.$transaction(async (tx) => {
      const [invitation] = await tx.$queryRaw<
        Pick<
          InvitationModel,
          | 'guildId'
          | 'status'
          | 'expiresAt'
          | 'acceptanceId'
          | 'responseNextAttemptAt'
        >[]
      >`
        SELECT guild_id AS "guildId", status, expires_at AS "expiresAt",
          acceptance_id AS "acceptanceId", response_next_attempt_at AS "responseNextAttemptAt"
        FROM invitations
        WHERE id = ${invitationId} AND receiver_id = ${userId}
        FOR UPDATE
      `;
      if (!invitation) {
        throw new RpcException({
          code: RpcStatus.NOT_FOUND,
          details: 'Приглашение не найдено',
        });
      }
      if (invitation.status === status) return;

      const now = new Date();
      if (
        invitation.status === InvitationStatus.EXPIRED ||
        (invitation.status === InvitationStatus.PENDING &&
          invitation.expiresAt <= now)
      ) {
        throw new RpcException({
          code: RpcStatus.FAILED_PRECONDITION,
          details: EXPIRED_INVITATION_MESSAGE,
        });
      }
      if (invitation.status !== InvitationStatus.PENDING) {
        throw new RpcException({
          code: RpcStatus.FAILED_PRECONDITION,
          details: 'Решение по приглашению уже принято',
        });
      }
      if (status === InvitationStatus.DECLINED) {
        if (invitation.acceptanceId) {
          throw new RpcException({
            code: RpcStatus.FAILED_PRECONDITION,
            details: 'Принятие приглашения уже начато',
          });
        }
        await tx.invitation.update({
          where: { id: invitationId },
          data: { status, responseNextAttemptAt: now },
        });
        return;
      }

      if (
        invitation.responseNextAttemptAt &&
        invitation.responseNextAttemptAt > now
      ) {
        throw new RpcException({
          code: RpcStatus.UNAVAILABLE,
          details: 'Принятие приглашения ещё обрабатывается',
        });
      }
      // Тот же ключ нужен на случай, если вступление прошло, а ответ потерялся.
      const acceptanceId = invitation.acceptanceId ?? randomUUID();
      const responseNextAttemptAt = new Date(
        now.getTime() + ACCEPTANCE_LEASE_MS,
      );
      await tx.invitation.update({
        where: { id: invitationId },
        data: { acceptanceId, responseNextAttemptAt },
      });
      return {
        id: invitationId,
        guildId: invitation.guildId,
        userId,
        acceptanceId,
        responseNextAttemptAt,
      };
    });
  }

  private async joinGuild({
    id,
    guildId,
    userId,
    acceptanceId,
    responseNextAttemptAt,
  }: AcceptanceClaim) {
    const where = {
      id,
      acceptanceId,
      responseNextAttemptAt,
      status: InvitationStatus.PENDING,
    };
    try {
      await this.guildClient.joinFromInvitation(
        { guildId, userId },
        acceptanceId,
      );
    } catch (error) {
      const code = getRpcError(error)?.code;
      const rejected =
        code === RpcStatus.NOT_FOUND || code === RpcStatus.PERMISSION_DENIED;
      await this.prisma.invitation
        .updateMany({
          where,
          data: {
            acceptanceId: rejected ? null : acceptanceId,
            responseNextAttemptAt: null,
          },
        })
        .catch((cleanupError: unknown) =>
          this.logger.error(
            'Не удалось освободить попытку принятия приглашения',
            cleanupError,
          ),
        );
      throw error;
    }

    const { count } = await this.prisma.invitation.updateMany({
      where,
      data: {
        status: InvitationStatus.ACCEPTED,
        acceptanceId: null,
        responseNextAttemptAt: new Date(),
      },
    });
    if (count === 0) {
      throw new RpcException({
        code: RpcStatus.UNAVAILABLE,
        details:
          'Состояние приглашения изменилось. Обновите список приглашений',
      });
    }
  }
}
