import { Module } from '@nestjs/common';
import { GatewayRpcModule } from '@lib-infrastructure/gateway-rpc/worker';
import { IdentityController } from './identity.controller';

@Module({
  imports: [GatewayRpcModule.forRoot()],
  controllers: [IdentityController],
})
export class IdentityTcpModule {}
