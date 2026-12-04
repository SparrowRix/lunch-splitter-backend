import { Module } from '@nestjs/common';
import { BillPaymentsService } from './bill-payments.service';
import { BillViewService } from './bill-view.service';
import { BillsService } from './bills.service';

@Module({
  providers: [BillsService, BillViewService, BillPaymentsService],
  exports: [BillsService, BillViewService, BillPaymentsService],
})
export class BillsModule {}
