import { Module } from '@nestjs/common';
import { BillPaymentsService } from './bill-payments.service';
import { BillViewService } from './bill-view.service';
import { CardEncryptionService } from './card-encryption.service';
import { CardsService } from './cards.service';
import { BillsService } from './bills.service';
import { DebtsService } from './debts.service';
import { GroupHistoryService } from './group-history.service';
import { GroupReportService } from './report/group-report.service';

@Module({
  providers: [
    BillsService,
    BillViewService,
    BillPaymentsService,
    DebtsService,
    CardsService,
    GroupHistoryService,
    GroupReportService,
    CardEncryptionService,
  ],
  exports: [
    GroupReportService,
    BillsService,
    BillViewService,
    BillPaymentsService,
    DebtsService,
    CardsService,
    GroupHistoryService,
    CardEncryptionService,
  ],
})
export class BillsModule {}
