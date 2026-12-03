"""Offline atomicity and private endpoint contracts; no live Synapse or account access."""

import contextlib
import importlib.util
import io
import json
from pathlib import Path
import sqlite3
import sys
from types import ModuleType, SimpleNamespace as N
import unittest
from unittest.mock import patch


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def fake_module(name, **values):
    module = ModuleType(name)
    vars(module).update(values)
    return module


class StoreError(Exception):
    def __init__(self, errcode):
        self.errcode = errcode


class SynapseError(Exception):
    pass


def respond(request, code, payload):
    request.response = (code, payload)


root = Path(__file__).resolve().parents[2]
with patch.dict(sys.modules, {
    "synapse": fake_module("synapse", __version__="1.165.0"),
    "synapse.api": fake_module("synapse.api"),
    "synapse.api.errors": fake_module("synapse.api.errors", StoreError=StoreError, SynapseError=SynapseError,
                                      Codes=N(USER_IN_USE="M_USER_IN_USE")),
    "synapse.handlers": fake_module("synapse.handlers"),
    "synapse.handlers.oidc": fake_module("synapse.handlers.oidc", JinjaOidcMappingProvider=object),
    "synapse.http": fake_module("synapse.http"),
    "synapse.http.server": fake_module("synapse.http.server", respond_with_json=respond),
    "synapse.module_api": fake_module("synapse.module_api", DirectServeJsonResource=object),
}):
    provision = load("isolated_provision", root / "synapse-modules/tavern_account_provision.py")
cli = load("isolated_provision_cli", root / "deploy/tavern-account-provision.py")
identity = "@pl_42:" + provision.SERVER


class DataStore:
    def __init__(self):
        self.db = sqlite3.connect(":memory:")
        self.db.executescript("""
            CREATE TABLE users (name TEXT PRIMARY KEY, is_guest BOOLEAN DEFAULT 0,
                appservice_id TEXT, user_type TEXT, deactivated BOOLEAN DEFAULT 0,
                locked BOOLEAN DEFAULT 0, suspended BOOLEAN DEFAULT 0);
            CREATE TABLE user_external_ids (auth_provider TEXT, external_id TEXT, user_id TEXT,
                UNIQUE(auth_provider, external_id), UNIQUE(auth_provider, user_id));
        """)
        self.database_engine = N(module=sqlite3)
        self.db_pool = N(runInteraction=self.interaction)
        self.fail_mapping = False
        self.fail_create = False
        self.locked = False
        self.reserved = False

    def check_user_id_not_reserved_by_service(self, name):
        assert self.locked and name == identity
        if self.reserved:
            raise SynapseError()

    @contextlib.asynccontextmanager
    async def queue(self, provider):
        assert provider == provision.PROVIDER
        assert not self.locked
        self.locked = True
        try:
            yield
        finally:
            self.locked = False

    async def interaction(self, desc, fn, *args):
        assert self.locked
        with self.db:
            cursor = self.db.cursor()
            try:
                return fn(cursor, *args)
            finally:
                cursor.close()

    def _register_user(self, txn, name, password_hash, was_guest, make_guest,
                       appservice_id, display_name, admin, user_type, shadow_banned, approved):
        assert display_name == name.split(":")[0][1:]
        assert not any((password_hash, was_guest, make_guest, appservice_id, admin,
                        user_type, shadow_banned, approved))
        if self.fail_create:
            raise StoreError("M_USER_IN_USE")
        txn.execute("INSERT INTO users(name) VALUES (?)", (name,))

    def _record_user_external_id_txn(self, txn, provider, subject, name):
        txn.execute("INSERT INTO user_external_ids VALUES (?, ?, ?)", (provider, subject, name))
        if self.fail_mapping:
            raise sqlite3.IntegrityError("synthetic race")

    def rows(self):
        return self.db.execute("SELECT count(*) FROM users").fetchone()[0]


class ProjectionTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.store = DataStore()
        self.projection = provision.Projector(self.store, self.store, self.store)

    async def asyncTearDown(self):
        self.store.db.close()

    async def test_preview_then_idempotent_create(self):
        self.assertEqual(await self.projection.ensure("42", False), "missing")
        self.assertEqual(self.store.rows(), 0)
        self.assertEqual(await self.projection.ensure("42", True), "created")
        self.assertEqual(await self.projection.ensure("42", True), "present")
        self.assertEqual(await self.projection.ensure("42", False), "present")
        self.assertEqual(self.store.rows(), 1)
        self.assertEqual(self.store.db.execute("SELECT * FROM user_external_ids").fetchall(),
                         [(provision.PROVIDER, "42", identity)])

    async def test_appservice_reserved_namespace_is_rejected_before_writes(self):
        self.store.reserved = True
        self.assertEqual(await self.projection.ensure("42", True), "conflict")
        self.assertEqual(self.store.rows(), 0)

    async def test_existing_canonical_without_link_is_conflict(self):
        with self.store.db:
            self.store.db.execute("INSERT INTO users(name) VALUES (?)", (identity,))
        self.assertEqual(await self.projection.ensure("42", True), "conflict")
        self.assertEqual(self.store.db.execute("SELECT * FROM user_external_ids").fetchall(), [])

    async def test_case_variant_and_existing_subject_on_other_id_are_conflicts(self):
        with self.store.db:
            self.store.db.execute("INSERT INTO users(name) VALUES (?)", (identity.upper(),))
        self.assertEqual(await self.projection.ensure("42", True), "conflict")
        with self.store.db:
            self.store.db.execute("DELETE FROM users")
            self.store.db.execute("INSERT INTO user_external_ids VALUES (?, ?, ?)",
                                  (provision.PROVIDER, "42", "@old:" + provision.SERVER))
        self.assertEqual(await self.projection.ensure("42", True), "conflict")
        self.assertEqual(self.store.rows(), 0)

    async def test_locked_existing_identity_not_reactivated(self):
        self.assertEqual(await self.projection.ensure("42", True), "created")
        with self.store.db:
            self.store.db.execute("UPDATE users SET locked=1")
        self.assertEqual(await self.projection.ensure("42", True), "conflict")
        self.assertEqual(self.store.db.execute("SELECT locked FROM users").fetchall(), [(1,)])

    async def test_mapping_failure_rollback_including_new_user(self):
        self.store.fail_mapping = True
        self.assertEqual(await self.projection.ensure("42", True), "conflict")
        self.assertEqual(self.store.rows(), 0)
        self.assertEqual(self.store.db.execute("SELECT * FROM user_external_ids").fetchall(), [])

    async def test_create_failure_never_binds_an_existing_user(self):
        self.store.fail_create = True
        self.assertEqual(await self.projection.ensure("42", True), "conflict")
        self.assertEqual(self.store.rows(), 0)


class PrivateRouteTests(unittest.IsolatedAsyncioTestCase):
    async def test_unauthorized_duplicate_and_malformed_denied_without_projection(self):
        calls = []

        async def ensure(subject, apply):
            calls.append((subject, apply))
            return "missing"

        resource = provision.ProvisionResource(N(ensure=ensure), b"x" * 43)

        def request(headers, body):
            return N(requestHeaders=N(getRawHeaders=lambda _: headers), content=io.BytesIO(body),
                     setHeader=lambda *a: None)

        for headers in ([], [b"invalid"], [resource.token, resource.token]):
            item = request(headers, b'{"subject":"42","apply":false}')
            await resource._async_render_POST(item)
            self.assertEqual(item.response[0], 404)
        for body in (b'{"subject":"42","subject":"43","apply":true}',
                     b'{"subject":"42","apply":0}', b'{"subject":42,"apply":false}'):
            item = request([resource.token], body)
            await resource._async_render_POST(item)
            self.assertEqual(item.response[0], 400)
        self.assertEqual(calls, [])
        item = request([resource.token], b'{"subject":"42","apply":false}')
        await resource._async_render_POST(item)
        self.assertEqual(item.response, (200, {"status": "missing"}))
        self.assertEqual(calls, [("42", False)])


class StartupTests(unittest.TestCase):
    def test_only_expected_single_process_provider_and_mapper_are_accepted(self):
        mapper = N(localpart_template=N(render=lambda *, user: "pl_" + user["sub"]),
                   subject_template=N(render=lambda *, user: user["sub"]))
        provider = N(idp_id=provision.PROVIDER, issuer=provision.ISSUER,
                     client_id=provision.AUDIENCE, pkce_method="always",
                     allow_existing_users=False, enable_registration=True,
                     attribute_requirements=[], user_mapping_provider_class=object,
                     user_mapping_provider_config=mapper)
        worker = N(worker_app=None, instance_map={})
        config = N(worker=worker, oidc=N(oidc_providers=[provider]),
                   registration=N(enable_registration=False))
        store = N(_register_user=lambda: None, _record_user_external_id_txn=lambda: None)
        hs = N(hostname=provision.SERVER, config=config, get_datastores=lambda: N(main=store),
               get_sso_handler=lambda: N(_mapping_lock=object()),
               get_registration_handler=lambda: object())
        registered = []
        api = N(_hs=hs, register_web_resource=lambda path, res: registered.append(path))
        config_value = {"single_process": True}
        with patch.object(provision, "read_service_token", return_value=b"x" * 43):
            provision.TavernAccountProvision(config_value, api)
            self.assertEqual(registered, [provision.ROUTE])
            for target, key, invalid in ((worker, "worker_app", "worker"),
                                         (worker, "instance_map", {"worker": object()}),
                                         (provider, "issuer", "https://wrong.example"),
                                         (provider, "client_id", "different-service"),
                                         (provider, "allow_existing_users", True),
                                         (mapper, "subject_template", N(render=lambda **kw: "wrong"))):
                with self.subTest(key=key), patch.object(target, key, invalid):
                    with self.assertRaises(ValueError):
                        provision.TavernAccountProvision(config_value, api)
            self.assertEqual(registered, [provision.ROUTE])


class CliTests(unittest.TestCase):
    def test_subject_only(self):
        self.assertEqual(cli.parse_input(b'{"subject":"42"}'), "42")
        for bad in (b'{"subject":42}', b'{"subject":"42","apply":true}',
                    b'{"subject":"42","subject":"41"}', b'{"subject":"01"}'):
            with self.assertRaises(ValueError):
                cli.parse_input(bad)

    def test_fixed_private_http_client_and_dry_run_result(self):
        def open_(req, timeout):
            self.assertEqual(req.full_url, cli.URL)
            self.assertEqual(req.get_method(), "POST")
            self.assertEqual(req.get_header("Authorization"), "Bearer " + "z" * 43)
            self.assertEqual(json.loads(req.data), {"subject": "42", "apply": False})
            self.assertEqual(timeout, 8)
            return io.BytesIO(b'{"status":"missing"}')

        self.assertEqual(cli.project("42", False, "z" * 43, N(open=open_)), "missing")
        with self.assertRaises(ValueError):
            cli.project("42", False, "z" * 43, N(open=lambda *a, **kw: io.BytesIO(b'{"status":"created"}')))
        self.assertIsNone(cli.NoRedirect().redirect_request(None, None, 302, "", {}, "https://example.com"))


if __name__ == "__main__":
    unittest.main()
