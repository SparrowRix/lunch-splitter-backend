-- AlterTable
ALTER TABLE "bills" ADD COLUMN     "client_request_id" UUID;

-- CreateIndex
CREATE UNIQUE INDEX "bills_client_request_id_key" ON "bills"("client_request_id");

