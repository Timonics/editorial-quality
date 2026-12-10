-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateTable
CREATE TABLE "generated_posts" (
    "post_uuid" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "generated_posts_pkey" PRIMARY KEY ("post_uuid")
);

-- CreateTable
CREATE TABLE "client_configs" (
    "client_key" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "blog_uuid" TEXT NOT NULL,
    "domain" TEXT NOT NULL,
    "llm_provider" TEXT,
    "llm_model" TEXT,
    "llm_base_url" TEXT,
    "llm_api_key_encrypted" TEXT,
    "cerberus_app_id" TEXT,
    "cerberus_app_secret_encrypted" TEXT,
    "created_by" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "client_configs_pkey" PRIMARY KEY ("client_key")
);

-- CreateTable
CREATE TABLE "draft_job_artifacts" (
    "job_id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "data" JSONB NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "draft_job_artifacts_pkey" PRIMARY KEY ("job_id","key")
);

-- CreateIndex
CREATE INDEX "generated_posts_tenant_id_idx" ON "generated_posts"("tenant_id");

-- CreateIndex
CREATE INDEX "client_configs_tenant_id_idx" ON "client_configs"("tenant_id");

-- CreateIndex
CREATE INDEX "client_configs_blog_uuid_idx" ON "client_configs"("blog_uuid");

-- CreateIndex
CREATE INDEX "client_configs_domain_idx" ON "client_configs"("domain");

-- CreateIndex
CREATE UNIQUE INDEX "client_configs_tenant_id_blog_uuid_key" ON "client_configs"("tenant_id", "blog_uuid");

-- CreateIndex
CREATE INDEX "draft_job_artifacts_created_at_idx" ON "draft_job_artifacts"("created_at");

