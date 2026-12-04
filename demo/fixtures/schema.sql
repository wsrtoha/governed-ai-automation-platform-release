-- Demo schema for the local-stack demonstrations (Demo C and Demo D).
-- RECONSTRUCTED from the SQL in the sanitized workflows; it is not the production schema.
-- Column types are the narrowest that satisfy those queries. Synthetic seed rows only.

CREATE TABLE p12_master_switch (
  id      int PRIMARY KEY,
  enabled boolean NOT NULL
);
INSERT INTO p12_master_switch VALUES (1, true);

CREATE TABLE p12_nano_config (
  id                     int PRIMARY KEY,
  nano_enabled           boolean NOT NULL,
  error_reporter_enabled boolean NOT NULL
);
INSERT INTO p12_nano_config VALUES (1, true, true);

CREATE TABLE p12_ping_status (
  id                 int PRIMARY KEY,
  last_ping_at       timestamptz,
  battery_level      int,
  charging           boolean,
  connection_ok      boolean,
  transport          text,
  app_version        text,
  monitor_started_at timestamptz,
  last_alert_at      timestamptz
);

CREATE TABLE p12_error_report_state (
  workflow_name    text PRIMARY KEY,
  last_report_at   timestamptz,
  suppressed_count int NOT NULL DEFAULT 0
);

CREATE TABLE p12_error_reports (
  report_id      bigserial PRIMARY KEY,
  workflow_name  text,
  node_name      text,
  error_message  text,
  occurred_at    timestamptz,
  disposition    text,
  disposition_at timestamptz
);

CREATE TABLE p12_sms_inbox (
  id                  bigserial PRIMARY KEY,
  message_id          text NOT NULL,
  delivery_id         text,
  sender              text,
  sender_is_shortcode boolean,
  body                text,
  received_at         timestamptz NOT NULL,
  ingested_at         timestamptz NOT NULL DEFAULT now(),
  status              text NOT NULL,
  layer1_reason       text,
  processed_at        timestamptz,
  obligation_json     jsonb,
  nano_audit_json     jsonb,
  nano_audited_at     timestamptz,
  UNIQUE (message_id, received_at)
);

CREATE TABLE p12_sms_drops (
  id                  bigserial PRIMARY KEY,
  received_at         timestamptz,
  dropped_at          timestamptz NOT NULL DEFAULT now(),
  sender              text,
  sender_is_shortcode boolean,
  body_length         int,
  rule_fired          text,
  digit_token_count   int,
  longest_digit_run   int,
  has_dollar          boolean,
  has_letters         boolean
);

-- Demo D: paper-mail pipeline (Document Sensitivity Classifier, Bridge Sender).
CREATE TABLE p12_corr_alias (
  alias_text   text PRIMARY KEY,
  canonical_id int NOT NULL
);

CREATE TABLE p12_bridge_sender_rules (
  correspondent_id int PRIMARY KEY,
  policy           text NOT NULL
);

CREATE TABLE p12_autoname_audit (
  id                          bigserial PRIMARY KEY,
  ts                          timestamptz,
  doc_id                      int,
  op                          text,
  title_before_hash           text,
  title_after_hash            text,
  wrote_title                 boolean,
  correspondent_intended_hash text,
  confidence                  numeric,
  auto                        boolean
);

CREATE TABLE p12_bridge_queue (
  id              bigserial PRIMARY KEY,
  doc_id          int NOT NULL,
  obligation_type text,
  due_date        date,
  amount          numeric,
  correspondent   text,
  doc_title       text,
  requires_action boolean,
  action_reason   text,
  sent            boolean NOT NULL DEFAULT false,
  sent_at         timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  egress_class    text            -- 'full' or 'generic'; NULL for rows queued before the column existed (DSC v1.13.3, Bridge Sender v1.2)
);

-- Per-document egress class (DSC v1.13.3): the cloud matcher's known list holds only correspondents
-- with at least one 'full' document, or with no documents.
CREATE TABLE p12_doc_egress (
  doc_id        int PRIMARY KEY,
  correspondent text,
  egress_class  text,
  ts            timestamptz NOT NULL DEFAULT now()
);

-- Local error reports (P12 local error path; DSC v1.13.5 writes egress-table failures here, ids only)
CREATE TABLE IF NOT EXISTS p12_error_reports (
  report_id      bigserial PRIMARY KEY,
  workflow_name  text,
  node_name      text,
  error_message  text,
  occurred_at    timestamptz NOT NULL DEFAULT now(),
  disposition    text,
  disposition_at timestamptz
);
