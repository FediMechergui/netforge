-- Platform-owned executable bundles; these records contain no school or learner data.
CREATE TABLE engine_runtimes (
  engine_build text PRIMARY KEY CHECK (engine_build ~ '^[0-9a-f]{64}$'),
  manifest jsonb NOT NULL CHECK (octet_length(manifest::text)<4096),
  created_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON engine_runtimes FROM PUBLIC;
GRANT SELECT,INSERT ON engine_runtimes TO netforge_app;
