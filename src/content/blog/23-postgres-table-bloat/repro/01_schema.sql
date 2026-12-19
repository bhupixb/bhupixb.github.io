-- A generic audit table: IDs, names, a message, a JSON blob, timestamps.
CREATE EXTENSION IF NOT EXISTS pgstattuple;
CREATE EXTENSION IF NOT EXISTS pg_repack;

DROP TABLE IF EXISTS audit_event, audit_event_archive;

CREATE TABLE audit_event (
  id                uuid PRIMARY KEY,
  tenant_id         uuid,
  group_id          uuid,
  tenant_name       varchar(255),
  workspace_id      uuid,
  workspace_name    varchar(255),
  item_id           uuid,
  item_name         varchar(255),
  user_id           uuid,
  user_email        varchar(255),
  acting_as_email   varchar(255),
  entity_name       varchar(255) NOT NULL,
  job_id            uuid,
  token_id          uuid,
  token_name        varchar(255),
  user_agent        varchar(512),
  client_ip         varchar(64),
  message           text NOT NULL,
  is_successful     boolean NOT NULL,
  is_rollback       boolean NOT NULL DEFAULT false,
  object_type       varchar(255) NOT NULL
    CHECK (object_type IN ('ITEM','WORKSPACE','USER','TOKEN','JOB','SETTING','REPORT')),
  event_type        varchar(255) NOT NULL
    CHECK (event_type IN ('CREATE','UPDATE','DELETE','ENABLE','DISABLE','LOGIN','INVITE')),
  details           json,
  created_on        timestamptz NOT NULL,
  updated_on        timestamptz
);
CREATE INDEX audit_event_tenant_id ON audit_event(tenant_id);

CREATE TABLE audit_event_archive (LIKE audit_event INCLUDING DEFAULTS);
