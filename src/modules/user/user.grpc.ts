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
}
