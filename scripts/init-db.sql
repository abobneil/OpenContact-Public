-- Fresh volumes only. Keep the cluster administrator separate from the app.
\set ON_ERROR_STOP on
\getenv app_password OPENCONTACT_PASSWORD
SET log_statement = 'none';
SET log_min_error_statement = 'panic';
CREATE ROLE opencontact LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD :'app_password';
REVOKE ALL ON DATABASE opencontact FROM PUBLIC;
GRANT CONNECT ON DATABASE opencontact TO opencontact;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE, CREATE ON SCHEMA public TO opencontact;
