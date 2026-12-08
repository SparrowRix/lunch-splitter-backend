-- Темы группы-форума, которые видел бот, и признак «тему для чеков выбрали сами».
ALTER TABLE "groups" ADD COLUMN "topic_pinned" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "group_topics" (
    "group_id" UUID NOT NULL,
    "thread_id" INTEGER NOT NULL,
    "name" VARCHAR(255) NOT NULL,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "group_topics_pkey" PRIMARY KEY ("group_id","thread_id")
);

ALTER TABLE "group_topics" ADD CONSTRAINT "group_topics_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "groups"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Уже найденная тема «Obeti» остаётся темой для чеков и попадает в список тем.
INSERT INTO "group_topics" ("group_id", "thread_id", "name", "updated_at")
SELECT "id", "obeti_thread_id", 'Obeti', now() FROM "groups" WHERE "obeti_thread_id" IS NOT NULL;
