import type { UserProfile } from '@voice-chat/contracts/gen/ts/common';
import type { Invitation } from '@voice-chat/contracts/gen/ts/invitation';
import type { InvitationModel } from 'prisma/generated/models';

export const EXPIRED_INVITATION_MESSAGE =
  'Срок приглашения истёк. Запросите новое приглашение.';

const GRPC_STATUS = {
  PENDING: 0,
  ACCEPTED: 1,
  DECLINED: 2,
  EXPIRED: 3,
} satisfies Record<InvitationModel['status'], Invitation['status']>;

export function mapInvitation(
  invitation: InvitationModel,
  profiles?: ReadonlyMap<string, UserProfile>,
): Invitation {
  const {
    id,
    guildId,
    senderId,
    receiverId,
    status,
    invitedRole,
    createdAt,
    expiresAt,
  } = invitation;
  return {
    id,
    guildId,
    senderId,
    receiverId,
    status: GRPC_STATUS[status],
    invitedRole,
    createdAt: createdAt.toISOString(),
    expiresAt: expiresAt.toISOString(),
    senderInfo: profiles?.get(senderId),
    receiverInfo: profiles?.get(receiverId),
  };
}
