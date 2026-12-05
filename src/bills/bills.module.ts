import { Module } from '@nestjs/common';
import { BillPaymentsService } from './bill-payments.service';
import { BillViewService } from './bill-view.service';
import { CardsService } from './cards.service';
import { BillsService } from './bills.service';
import { DebtsService } from './debts.service';

@Module({
  providers: [BillsService, BillViewService, BillPaymentsService, DebtsService, CardsService],
  exports: [BillsService, BillViewService, BillPaymentsService, DebtsService, CardsService],
})
export class BillsModule {}
