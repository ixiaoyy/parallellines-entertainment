# Tavern account projection (candidate)

This is a non-enabled companion for provisioning **already verified/active**
ParallelLines subjects. Never consume `user.created` while it still has
`pending_verification`. The trusted caller only passes the canonical Main
subject, not a nickname, email, password, credential or room information.

- The native identifier remains `@pl_<subject>:matrix.pingxingxian.space` mapped
  to precisely the current `oidc-parallellines` provider. This is not a login,
  guest upgrade, account merge, or room join. Existing aliases, sessions,
  devices, memberships, room history, and directory visibility stay unchanged.
- The initial native display label is the localpart `pl_<subject>`. Enrollment
  does not prefill a main-site nickname. Users may still set their display name
  in Element. An unshared nickname is not guaranteed to be directory-discoverable;
  invite by the full Matrix ID.
- Synapse 1.165.0 single process only. The module shares its SSO mapping lock
  and uses the two version-pinned native datastore transactions hooks in one
  transaction. No admin PUT (which can update a conflicting account) and no direct
  inserts/updates from the operator. If an account or the mapping already exists
  but does not match, report `conflict` and never repair it by merging accounts.
- This is an isolated runtime candidate. Before enabling it, check exact
  official version, OIDC configuration, registered module ordering and port
  binding; test in a pinned single-process instance with an isolated PostgreSQL
  database and native SSO acceptance. Do not enable this module on worker
  deployments or with concurrent independent account creation mechanisms.

## Private installation contract

After separate deployment review, copy the exact module source to the existing
Synapse module directory and merge the supplied entry into Synapse's existing
`modules` list (do not replace other entries). The sole extra deployment file is
a different random 32-byte base64url service token (43 characters, optional LF),
owned by the Synapse process with mode `0600`, at
`/data/tavern-account-provision-token` in the container. The Linux host CLI is
run by the authorized local operator and reads that mounted file directly.

Confirm the loopback listener for this dedicated service remains
`127.0.0.1:13102`; the route is
`/_parallellines/tavern-account-provision/v1`, outside the Matrix edge
proxy's allowed prefixes. Verify the exact route yields 404 via public ingress
without ever giving the public probe a credential. Do not publish the private
endpoint, token, console input, or native error messages; proxy and redirect
use are disabled in the CLI. A missing or incorrect credential returns 404.
Keep the service token exclusive to a host-side verified-account job.

## CLI interface

On the authorized host, send one JSON record on stdin:

```sh
printf '%s\n' '{"subject":"42"}' | python3 -B deploy/tavern-account-provision.py
printf '%s\n' '{"subject":"42"}' | python3 -B deploy/tavern-account-provision.py --apply
```

Use synthetic subjects only in a test instance. Dry run returns a single JSON
`status` of `present`, `missing` or `conflict` and makes no state changes.
Apply returns `created`, `present` or `conflict`; conflict is a terminal
per-target result the caller must honor. Retry operational failures separately
and with a cap, revalidating the Main account first. No subjects or personal
data are returned in receipts. To revert, remove the new module configuration
under normal release procedures; keep all users and data already created.
