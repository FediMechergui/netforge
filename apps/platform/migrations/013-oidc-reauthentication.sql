-- Bind fresh-authentication requests to their original browser state.
ALTER TABLE oidc_states ADD COLUMN requested_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE oidc_states ADD COLUMN reauthenticate boolean NOT NULL DEFAULT false;
