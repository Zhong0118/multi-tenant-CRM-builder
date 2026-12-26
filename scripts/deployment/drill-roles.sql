-- Only on a newly initialized drill cluster, connected as its owner.
-- CREATE (never ALTER) so an existing role stops the entire transaction.
\set ON_ERROR_STOP on
BEGIN;
\getenv password DRILL_APP_PASSWORD
CREATE ROLE crm_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD :'password';
CREATE ROLE crm_registration_probe NOLOGIN NOINHERIT NOBYPASSRLS;
CREATE ROLE crm_pool_reclaimer NOLOGIN NOINHERIT NOBYPASSRLS;
CREATE ROLE crm_notification_writer NOLOGIN NOINHERIT NOBYPASSRLS;
CREATE ROLE crm_ai_writer NOLOGIN NOINHERIT NOBYPASSRLS;
CREATE ROLE crm_telephony_writer NOLOGIN NOINHERIT NOBYPASSRLS;
COMMIT;
