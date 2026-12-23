import { Injectable } from '@nestjs/common';
import type { ClientGrpc } from '@nestjs/microservices';
import { Metadata } from '@grpc/grpc-js';
import { InjectGrpcClient } from '@voice-chat/common';
import type {
  GuildServiceClient,
  JoinUserToGuildRequest,
} from '@voice-chat/contracts/gen/ts/guilds';
import { DeadlineGrpcClient } from '../../shared/grpc/deadline-grpc.client';

@Injectable()
export class GuildClientGrpc extends DeadlineGrpcClient<GuildServiceClient> {
  constructor(@InjectGrpcClient('GUILD_PACKAGE') client: ClientGrpc) {
    super(client, 'GuildService');
  }

  joinFromInvitation(request: JoinUserToGuildRequest, acceptanceId: string) {
    const metadata = new Metadata();
    metadata.set('invitation-acceptance-id', acceptanceId);
    return this.callWithDeadline('joinUserToGuild', request, metadata);
  }
}
