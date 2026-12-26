-- Public counts must check in_public_pool as well as the stage. The existing
-- private owner/stage index does not carry that flag. Keep this a single
-- top-level statement so writes can continue during the index build.
CREATE INDEX CONCURRENTLY records_public_pool_stage_idx
  ON public.records (tenant_id, object_id, pool_stage)
  WHERE deleted_at IS NULL AND in_public_pool;
