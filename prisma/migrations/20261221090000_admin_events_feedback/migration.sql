-- «Admin panel»: журнал событий приложения и отзывы из Mini App (хранятся 30 дней).
CREATE TABLE "app_events" (
    "id" BIGSERIAL NOT NULL,
    "level" VARCHAR(5) NOT NULL,
    "source" VARCHAR(60) NOT NULL,
    "message" VARCHAR(500) NOT NULL,
    "meta" JSONB,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "app_events_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "app_events_created_at_idx" ON "app_events"("created_at");
CREATE INDEX "app_events_source_created_at_idx" ON "app_events"("source", "created_at");

CREATE TABLE "feedback" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "kind" VARCHAR(10) NOT NULL,
    "text" VARCHAR(1000) NOT NULL,
    "group_title" VARCHAR(255),
    "read_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "feedback_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "feedback_created_at_idx" ON "feedback"("created_at");

ALTER TABLE "feedback" ADD CONSTRAINT "feedback_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
