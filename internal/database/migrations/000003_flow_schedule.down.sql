DROP INDEX IF EXISTS idx_browse_history_platform_updated;
DROP INDEX IF EXISTS idx_content_id_deleted_type;
DROP INDEX IF EXISTS idx_content_account_account_content;
DROP INDEX IF EXISTS idx_account_created_id;
DROP INDEX IF EXISTS idx_download_task_content_deleted;
DROP INDEX IF EXISTS idx_download_task_status_deleted;

-- The initial schema already declares TEXT IDs. Keep that type on rollback:
-- newly recorded string IDs cannot be converted to INTEGER without data loss.
SELECT 1;

-- Remove the platform seeds introduced with automation and video support.
DELETE FROM platform WHERE id = 'iqiyi';
DELETE FROM platform WHERE id IN ('youku', 'tencent', 'mgtv', 'hongguo');

DROP TABLE IF EXISTS `flow_run_node_log`;

-- Drop the tag tables first because content_tag/account_tag reference tag.
DROP TABLE IF EXISTS `account_tag`;
DROP TABLE IF EXISTS `content_tag`;
DROP TABLE IF EXISTS `tag`;

-- Drop the scheduled workflow tables. Run history is not preserved because it
-- only ever referenced the schedule and flow identifiers it was created with.
DROP INDEX IF EXISTS `idx_flow_run_record_deleted_at`;
DROP INDEX IF EXISTS `idx_flow_run_record_status`;
DROP INDEX IF EXISTS `idx_flow_run_record_flow_id`;
DROP INDEX IF EXISTS `idx_flow_run_record_schedule_id`;
DROP TABLE IF EXISTS `flow_run_record`;

DROP INDEX IF EXISTS `idx_flow_schedule_deleted_at`;
DROP INDEX IF EXISTS `idx_flow_schedule_next_run_at`;
DROP INDEX IF EXISTS `idx_flow_schedule_flow_id`;
DROP TABLE IF EXISTS `flow_schedule`;

DROP TABLE IF EXISTS `user_flow_instance`;
DROP INDEX IF EXISTS `idx_user_flow_deleted_at`;
DROP TABLE IF EXISTS `user_flow`;
