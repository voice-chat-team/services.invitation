import { Metadata, type CallOptions } from '@grpc/grpc-js';
import type { ClientGrpc } from '@nestjs/microservices';
import { AbstractGrpcClient } from '@voice-chat/common';
import { lastValueFrom, type Observable } from 'rxjs';

const RESPONSE_RPC_TIMEOUT_MS = 5_000;

type UnaryService<T> = Record<keyof T, (payload: never) => Observable<unknown>>;
type ResponseOf<T> = T extends Observable<infer Response> ? Response : never;
type ServiceWithCallOptions<T extends UnaryService<T>> = {
  [K in keyof T]: (
    payload: Parameters<T[K]>[0],
    metadata: Metadata,
    options: CallOptions,
  ) => Observable<ResponseOf<ReturnType<T[K]>>>;
};

export abstract class DeadlineGrpcClient<
  T extends UnaryService<T>,
> extends AbstractGrpcClient<T> {
  private serviceWithOptions?: ServiceWithCallOptions<T>;

  protected constructor(
    private readonly grpc: ClientGrpc,
    private readonly grpcServiceName: string,
  ) {
    super(grpc, grpcServiceName);
  }

  callWithDeadline<K extends keyof T>(
    method: K,
    payload: Parameters<T[K]>[0],
    metadata = new Metadata(),
  ): Promise<ResponseOf<ReturnType<T[K]>>> {
    this.serviceWithOptions ??= this.grpc.getService<ServiceWithCallOptions<T>>(
      this.grpcServiceName,
    );
    return lastValueFrom(
      this.serviceWithOptions[method](payload, metadata, {
        deadline: Date.now() + RESPONSE_RPC_TIMEOUT_MS,
      }),
    );
  }
}
