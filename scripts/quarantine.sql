-- Only use on an isolated, freshly restored database with the app stopped.
-- Clear profile references and fail closed on old credentials.
BEGIN;
SET LOCAL search_path = public;
DELETE FROM sessions;
DELETE FROM dav_history;
DELETE FROM dav_versions;
UPDATE assignments SET live=false,pilot=null,revision=revision+1;
UPDATE devices SET blocked=true,account=null,profile=null,verifier=null,pending=null,state='inactive',
 retry_at=null,error='Restored from backup. Reconcile with Jamf before reauthorization.';
COMMIT;
