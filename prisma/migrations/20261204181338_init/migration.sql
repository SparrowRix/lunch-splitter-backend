-- CreateEnum
CREATE TYPE "BillPaymentStatus" AS ENUM ('PENDING', 'PAID');

-- CreateTable
CREATE TABLE "groups" (
    "id" UUID NOT NULL,
    "telegram_chat_id" BIGINT NOT NULL,
    "title" VARCHAR(255) NOT NULL,
    "obeti_thread_id" INTEGER,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "groups_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "users" (
    "id" UUID NOT NULL,
    "telegram_id" BIGINT,
    "full_name" VARCHAR(255) NOT NULL,
    "username" VARCHAR(64),
    "default_card_number" VARCHAR(19),
    "default_card_holder" VARCHAR(255),
    "default_card_bank" VARCHAR(100),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "group_members" (
    "group_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "is_group_member" BOOLEAN NOT NULL DEFAULT true,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "group_members_pkey" PRIMARY KEY ("group_id","user_id")
);

-- CreateTable
CREATE TABLE "bills" (
    "id" UUID NOT NULL,
    "group_id" UUID NOT NULL,
    "thread_id" INTEGER,
    "payer_id" UUID NOT NULL,
    "payer_name" VARCHAR(255) NOT NULL,
    "payer_card_number" VARCHAR(19),
    "payer_card_holder" VARCHAR(255),
    "payer_card_bank" VARCHAR(100),
    "subtotal" INTEGER NOT NULL,
    "service_fee_percent" DECIMAL(5,2) NOT NULL,
    "service_fee_amount" INTEGER NOT NULL,
    "total_amount" INTEGER NOT NULL,
    "receipt_image_url" TEXT,
    "summary_message_id" INTEGER,
    "created_by_user_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "bills_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "bill_items" (
    "id" UUID NOT NULL,
    "bill_id" UUID NOT NULL,
    "position" INTEGER NOT NULL,
    "name" VARCHAR(255) NOT NULL,
    "quantity" DECIMAL(10,3) NOT NULL DEFAULT 1,
    "total_price" INTEGER NOT NULL,

    CONSTRAINT "bill_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "bill_item_shares" (
    "id" UUID NOT NULL,
    "bill_item_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "share_ratio" INTEGER NOT NULL DEFAULT 1,
    "amount" INTEGER NOT NULL,

    CONSTRAINT "bill_item_shares_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "bill_payments" (
    "id" UUID NOT NULL,
    "bill_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "items_amount" INTEGER NOT NULL,
    "service_fee_amount" INTEGER NOT NULL,
    "amount_due" INTEGER NOT NULL,
    "status" "BillPaymentStatus" NOT NULL DEFAULT 'PENDING',
    "paid_at" TIMESTAMPTZ(3),

    CONSTRAINT "bill_payments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "groups_telegram_chat_id_key" ON "groups"("telegram_chat_id");

-- CreateIndex
CREATE UNIQUE INDEX "users_telegram_id_key" ON "users"("telegram_id");

-- CreateIndex
CREATE INDEX "group_members_user_id_idx" ON "group_members"("user_id");

-- CreateIndex
CREATE INDEX "bills_group_id_created_at_idx" ON "bills"("group_id", "created_at");

-- CreateIndex
CREATE INDEX "bills_payer_id_idx" ON "bills"("payer_id");

-- CreateIndex
CREATE UNIQUE INDEX "bill_items_bill_id_position_key" ON "bill_items"("bill_id", "position");

-- CreateIndex
CREATE INDEX "bill_item_shares_user_id_idx" ON "bill_item_shares"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "bill_item_shares_bill_item_id_user_id_key" ON "bill_item_shares"("bill_item_id", "user_id");

-- CreateIndex
CREATE INDEX "bill_payments_user_id_status_idx" ON "bill_payments"("user_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "bill_payments_bill_id_user_id_key" ON "bill_payments"("bill_id", "user_id");

-- AddForeignKey
ALTER TABLE "group_members" ADD CONSTRAINT "group_members_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "groups"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "group_members" ADD CONSTRAINT "group_members_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bills" ADD CONSTRAINT "bills_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "groups"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bills" ADD CONSTRAINT "bills_payer_id_fkey" FOREIGN KEY ("payer_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bill_items" ADD CONSTRAINT "bill_items_bill_id_fkey" FOREIGN KEY ("bill_id") REFERENCES "bills"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bill_item_shares" ADD CONSTRAINT "bill_item_shares_bill_item_id_fkey" FOREIGN KEY ("bill_item_id") REFERENCES "bill_items"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bill_item_shares" ADD CONSTRAINT "bill_item_shares_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bill_payments" ADD CONSTRAINT "bill_payments_bill_id_fkey" FOREIGN KEY ("bill_id") REFERENCES "bills"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bill_payments" ADD CONSTRAINT "bill_payments_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
