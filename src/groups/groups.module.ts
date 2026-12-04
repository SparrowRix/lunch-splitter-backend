import { Module } from '@nestjs/common';
import { GroupAccessService } from './group-access.service';
import { GroupsService } from './groups.service';

@Module({
  providers: [GroupsService, GroupAccessService],
  exports: [GroupsService, GroupAccessService],
})
export class GroupsModule {}
