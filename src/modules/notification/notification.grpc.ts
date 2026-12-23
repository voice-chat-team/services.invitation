import { Injectable } from '@nestjs/common';
import type { ClientGrpc } from '@nestjs/microservices';
import { InjectGrpcClient } from '@voice-chat/common';
import type { NotificationServiceClient } from '@voice-chat/contracts/gen/ts/notification';
import { DeadlineGrpcClient } from '../../shared/grpc/deadline-grpc.client';

@Injectable()
export class NotificationClientGrpc extends DeadlineGrpcClient<NotificationServiceClient> {
  constructor(@InjectGrpcClient('NOTIFICATION_PACKAGE') client: ClientGrpc) {
    super(client, 'NotificationService');
  }
}
