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

Use the exact reviewed source tree on the authorized Linux host. Never edit
homeserver.yaml directly: preparation hashes, main-login after images, and the
active Flux layer must close. Run from the reviewed source tree:

```sh
sudo python3 -B deploy/install-tavern-account-provision.py check
sudo python3 -B deploy/install-tavern-account-provision.py apply
sudo python3 -B deploy/install-tavern-account-provision.py rollback
```

The first command only checks the known receipt and the closed public route.
Apply stages an immutable module, issues its own random 32-byte base64url
service token in the mounted private directory, validates the candidate config
in the same image, appends exactly one module, and updates the registered
after-images under the existing main-login lock. It restarts only the same
Synapse container and verifies native/public health and private preview.
Rollback changes configuration only, inverts this layer before any previous
Flux/Invite/Main login restore, and preserves user accounts, devices, and all
messages. If a write or restart is interrupted, resume apply or roll back with
the same verified checkout; do not run an older installer or recovery-program
upgrade until this projection layer has been rolled back. The Linux CLI reads
the token directly from its private mounted file; no credential is printed.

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
