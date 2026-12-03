#!/usr/bin/env bash
# Only run in a disposable Linux environment. Never points to any public URL.
set -euo pipefail
root="$(cd -- "$(dirname -- "$0")/../../.." && pwd -P)"
cd -- "$root"

image='ghcr.io/element-hq/synapse:v1.165.0@sha256:673b4223c81a7634fd07d832b939a58f97081cfdaae7cdd2d1664cdcf7611b62'
pg='postgres:17@sha256:0d938e975177bef9f1f61f3f9dbcf2e0aa0a139568f66d3415ed8892eb97f6ac'
scratch="$(mktemp -d)"
prefix="tavern-projection-$(basename -- "$scratch" | tr -cd 'a-zA-Z0-9')"
network="$prefix"
db="$prefix-postgres"
syn="$prefix-synapse"
cleanup() {
  local status=$?
  trap - EXIT
  if ((status != 0)); then
    docker logs --tail 95 "$syn" 2>/dev/null || true
  fi
  docker rm -f "$syn" "$db" >/dev/null 2>&1 || true
  docker network rm "$network" >/dev/null 2>&1 || true
  rm -rf -- "$scratch"
  exit "$status"
}
trap cleanup EXIT

docker network create --internal "$network" >/dev/null
docker run -d --name "$db" --network "$network" --network-alias postgres \
  -e POSTGRES_DB=synapse -e POSTGRES_USER=synapse -e POSTGRES_PASSWORD=synthetic_unused_elsewhere \
  -e 'POSTGRES_INITDB_ARGS=--encoding=UTF8 --locale=C' \
  "$pg" >/dev/null
for i in $(seq 1 45); do
  if docker exec "$db" pg_isready -q -U synapse -d synapse -h 127.0.0.1; then break; fi
  sleep 1
done
docker exec "$db" pg_isready -q -U synapse -d synapse -h 127.0.0.1

mkdir -m 700 "$scratch/data"
docker run --rm --network none \
  -e SYNAPSE_SERVER_NAME=matrix.pingxingxian.space -e SYNAPSE_REPORT_STATS=no \
  -e UID="$(id -u)" -e GID="$(id -g)" \
  --volume "$scratch/data:/data" "$image" generate
docker run --rm --network none \
  --entrypoint python3 -e FIXTURE_UID="$(id -u)" -e FIXTURE_GID="$(id -g)" \
  --volume "$scratch/data:/data" \
  --volume "$root/synapse-modules/tavern_account_provision.py:/tmp/provision.py:ro" \
  --volume "$root/config/synapse-tavern-account-provision.yaml:/tmp/provision.yaml:ro" \
  "$image" -c '
from pathlib import Path
import os, secrets, shutil, yaml
root = Path("/data")
p = root / "homeserver.yaml"
config = yaml.safe_load(p.read_text())
config.update({
    "public_baseurl": "http://127.0.0.1:8008/",
    "enable_registration": False,
    "database": {
        "name": "psycopg2",
        "args": {"user": "synapse", "password": "synthetic_unused_elsewhere", "database": "synapse",
                 "host": "postgres", "cp_min": 1, "cp_max": 2},
    },
    # Pin the issuer checked by the module but never discover/call it.
    # No native login callback is attempted against these intentionally inert endpoints.
    "oidc_providers": [{
        "idp_id": "parallellines", "idp_name": "Synthetic fixture", "discover": False,
        "issuer": "https://pingxingxian.space/auth/oidc", "client_id": "parallellines-tavern",
        "client_secret": "synthetic_client_value", "pkce_method": "always",
        "client_auth_method": "client_secret_basic", "scopes": ["openid", "profile"],
        "user_profile_method": "userinfo_endpoint", "enable_registration": True,
        "authorization_endpoint": "https://disabled.fixture.invalid/authorize",
        "token_endpoint": "https://disabled.fixture.invalid/token",
        "userinfo_endpoint": "https://disabled.fixture.invalid/userinfo",
        "allow_existing_users": False,
        "user_mapping_provider": {"config": {"localpart_template": "pl_{{ user.sub }}"}},
    }],
})
config.update(yaml.safe_load(Path("/tmp/provision.yaml").read_text()))
p.write_text(yaml.safe_dump(config))
shutil.copyfile("/tmp/provision.py", root / "tavern_account_provision.py")
token_path = root / "tavern-account-provision-token"
token_path.write_text(secrets.token_urlsafe(32) + "\n")
token_path.chmod(0o600)
os.chown(token_path, int(os.environ["FIXTURE_UID"]), int(os.environ["FIXTURE_GID"]))
'
docker run -d --name "$syn" --network "$network" -e UID="$(id -u)" -e GID="$(id -g)" \
  --volume "$scratch/data:/data" "$image" >/dev/null

# Use the same pinned Python/PyYAML to run installer contracts with source mounted read-only.
docker run --rm --network none --entrypoint python3 --volume "$root:/src:ro" --workdir /src \
  "$image" -B -m unittest discover -s synapse-modules/tests -p 'test_tavern_account*.py'

# Run all HTTP probes inside the isolated container: no host ports, proxy, external network or credentials.
docker exec -i "$syn" python3 - <<'PY'
import json
from pathlib import Path
import time
import urllib.error
import urllib.request

root = "http://127.0.0.1:8008"
opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
for _ in range(55):
    try:
        with opener.open(root + "/health", timeout=2) as r:
            assert r.status == 200
        break
    except OSError:
        time.sleep(1)
else:
    raise SystemExit("Synapse fixture failed to start")

headers = {"Authorization": "Bearer " + Path("/data/tavern-account-provision-token").read_text().strip()}
path = root + "/_parallellines/tavern-account-provision/v1"


def call(value, headers=headers):
    req = urllib.request.Request(
        path, data=json.dumps(value).encode(), headers={**headers, "Content-Type": "application/json"},
        method="POST",
    )
    return opener.open(req, timeout=5)


def result(apply):
    with call({"subject": "42", "apply": apply}) as response:
        assert response.headers["Cache-Control"] is not None
        return json.load(response)


for creds in ({}, {"Authorization": "Bearer invalid"}):
    try:
        call({"subject": "42", "apply": True}, creds)
    except urllib.error.HTTPError as e:
        assert e.code == 404, e.code
    else:
        raise AssertionError("public caller could provision an account")
assert result(False) == {"status": "missing"}
assert result(True) == {"status": "created"}
assert result(True) == {"status": "present"}
assert result(False) == {"status": "present"}
with opener.open(root + "/_matrix/client/v3/login", timeout=5) as response:
    providers = [idp["id"] for flow in json.load(response)["flows"]
                 if flow["type"] == "m.login.sso" for idp in flow.get("identity_providers", [])]
assert providers == ["oidc-parallellines"], providers
with opener.open(root + "/_matrix/client/v3/profile/@pl_42:matrix.pingxingxian.space", timeout=5) as response:
    assert json.load(response)["displayname"] == "pl_42"
print("Private route, preview, create, repeat and native profile/login discovery OK")
PY
actual=$(docker exec "$db" psql -XAt -U synapse -d synapse -v ON_ERROR_STOP=1 -c \
  "SELECT u.name || ':' || e.auth_provider || ':' || e.external_id
   FROM users u JOIN user_external_ids e ON e.user_id = u.name
   WHERE u.name = '@pl_42:matrix.pingxingxian.space' AND u.admin = 0 AND u.password_hash IS NULL")
[[ "$actual" == '@pl_42:matrix.pingxingxian.space:oidc-parallellines:42' ]]
echo "Native PostgreSQL user and exact provider binding are present exactly once; no admin or password"
