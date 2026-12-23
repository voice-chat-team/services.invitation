import { Injectable } from '@nestjs/common';
import type { ClientGrpc } from '@nestjs/microservices';
import { InjectGrpcClient } from '@voice-chat/common';
import type { UserServiceClient } from '@voice-chat/contracts/gen/ts/user';
import { DeadlineGrpcClient } from '../../shared/grpc/deadline-grpc.client';

@Injectable()
export class UserClientGrpc extends DeadlineGrpcClient<UserServiceClient> {
  constructor(@InjectGrpcClient('USER_PACKAGE') client: ClientGrpc) {
    super(client, 'UserService');
  }

  async getProfiles(userIds: readonly string[]) {
    const { users } = await this.call('getRangeUsersById', {
      usersId: [...new Set(userIds)],
    });
    return new Map(users.map((user) => [user.id, user]));
  }
}
