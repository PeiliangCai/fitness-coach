CREATE TABLE IF NOT EXISTS service_metadata (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS accounts (
    id TEXT PRIMARY KEY,
    phone TEXT NOT NULL UNIQUE,
    auto_paid_meals INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS sessions (
    token_digest TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES accounts(id),
    expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sms_challenges (
    id TEXT PRIMARY KEY,
    phone TEXT NOT NULL,
    requester TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    state TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    code_digest TEXT
);
CREATE INDEX IF NOT EXISTS sms_phone_time ON sms_challenges(phone, created_at);
CREATE INDEX IF NOT EXISTS sms_requester_time ON sms_challenges(requester, created_at);

CREATE TABLE IF NOT EXISTS sms_challenge_flows (
    challenge_id TEXT PRIMARY KEY REFERENCES sms_challenges(id) ON DELETE CASCADE,
    intent TEXT NOT NULL CHECK (intent IN ('login', 'register')),
    receipt_nonce TEXT
);

CREATE TABLE IF NOT EXISTS records (
    user_id TEXT NOT NULL REFERENCES accounts(id),
    kind TEXT NOT NULL,
    id TEXT NOT NULL,
    data TEXT,
    version INTEGER NOT NULL,
    deleted INTEGER NOT NULL,
    PRIMARY KEY (user_id, kind, id)
);

CREATE TABLE IF NOT EXISTS sync_operations (
    user_id TEXT NOT NULL REFERENCES accounts(id),
    operation_id TEXT NOT NULL,
    result TEXT NOT NULL,
    PRIMARY KEY (user_id, operation_id)
);

CREATE TABLE IF NOT EXISTS account_activity_resets (
    user_id TEXT PRIMARY KEY REFERENCES accounts(id),
    generation INTEGER NOT NULL CHECK (generation > 0),
    cutoff TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS activity_reset_runs (
    id TEXT PRIMARY KEY,
    report TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS feedback_reports (
    number INTEGER PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES accounts(id),
    report_id TEXT NOT NULL,
    description TEXT NOT NULL,
    context TEXT NOT NULL,
    received_at TEXT NOT NULL,
    UNIQUE (user_id, report_id)
);
CREATE INDEX IF NOT EXISTS feedback_reports_by_id ON feedback_reports(report_id);

CREATE TABLE IF NOT EXISTS shares (
    code TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES accounts(id),
    template TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS wallet_ledger (
    user_id TEXT NOT NULL REFERENCES accounts(id),
    kind TEXT NOT NULL,
    reference TEXT NOT NULL,
    bucket TEXT NOT NULL CHECK (bucket IN ('gift', 'paid')),
    month TEXT NOT NULL,
    amount INTEGER NOT NULL,
    PRIMARY KEY (user_id, kind, reference, bucket)
);
CREATE INDEX IF NOT EXISTS wallet_balance ON wallet_ledger(user_id, bucket, month);

CREATE TABLE IF NOT EXISTS ai_tasks (
    user_id TEXT NOT NULL REFERENCES accounts(id),
    task_id TEXT NOT NULL,
    meal_target TEXT,
    request_digest TEXT NOT NULL,
    kind TEXT NOT NULL,
    tier TEXT NOT NULL,
    state TEXT NOT NULL,
    started_at INTEGER NOT NULL,
    model TEXT NOT NULL,
    price TEXT NOT NULL,
    gift_month TEXT NOT NULL,
    hold_gift INTEGER NOT NULL,
    hold_paid INTEGER NOT NULL,
    output TEXT,
    cost INTEGER,
    provider_id TEXT,
    usage TEXT,
    PRIMARY KEY (user_id, task_id)
);
CREATE INDEX IF NOT EXISTS ai_task_holds ON ai_tasks(user_id, state);
CREATE UNIQUE INDEX IF NOT EXISTS ai_meal_once ON ai_tasks(user_id, meal_target) WHERE meal_target IS NOT NULL;

CREATE TABLE IF NOT EXISTS retired_activity_tasks (
    user_id TEXT NOT NULL REFERENCES accounts(id),
    task_id TEXT NOT NULL,
    validated_output INTEGER NOT NULL CHECK (validated_output IN (0, 1)),
    PRIMARY KEY (user_id, task_id)
);

CREATE TABLE IF NOT EXISTS purchases (
    platform TEXT NOT NULL,
    environment TEXT NOT NULL,
    transaction_id TEXT NOT NULL,
    user_id TEXT NOT NULL REFERENCES accounts(id),
    product_id TEXT NOT NULL,
    credited INTEGER NOT NULL,
    jws_digest TEXT NOT NULL,
    PRIMARY KEY (platform, environment, transaction_id),
    UNIQUE (platform, environment, jws_digest)
);

CREATE TABLE IF NOT EXISTS wechat_orders (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES accounts(id),
    request_id TEXT NOT NULL,
    product_id TEXT NOT NULL,
    title TEXT NOT NULL,
    price_fen INTEGER NOT NULL CHECK (price_fen > 0),
    credited INTEGER NOT NULL CHECK (credited > 0),
    app_id TEXT NOT NULL,
    merchant_id TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('pending', 'paid', 'closed')),
    prepay_id TEXT,
    wechat_transaction_id TEXT UNIQUE,
    UNIQUE (user_id, request_id)
);
