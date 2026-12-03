"""Pinned, private Synapse account projection. No admin PUT or standalone SQL writes."""

from __future__ import annotations

import hmac
import json
import os
from pathlib import Path
import re
import stat

from synapse import __version__ as synapse_version
from synapse.api.errors import Codes, StoreError, SynapseError
from synapse.handlers.oidc import JinjaOidcMappingProvider
from synapse.http.server import respond_with_json
from synapse.module_api import DirectServeJsonResource

VERSION = "1.165.0"
ISSUER = "https://pingxingxian.space/auth/oidc"
AUDIENCE = "parallellines-tavern"
PROVIDER = "oidc-parallellines"
SERVER = "matrix.pingxingxian.space"
ROUTE = "/_parallellines/tavern-account-provision/v1"
TOKEN_PATH = Path("/data/tavern-account-provision-token")
MAX_BODY = 192
SUBJECT = re.compile(r"[1-9][0-9]{0,18}\Z")


def read_service_token(path=TOKEN_PATH):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as stream:
        info = os.fstat(stream.fileno())
        if not (stat.S_ISREG(info.st_mode) and stat.S_IMODE(info.st_mode) == 0o600
                and info.st_uid == os.geteuid() and info.st_nlink == 1):
            raise ValueError("Invalid projection token file permissions")
        token = stream.read(48)
    if not re.fullmatch(rb"[A-Za-z0-9_-]{43}\n?", token):
        raise ValueError("Invalid projection token format")
    return token.rstrip(b"\n")


def _unique_pairs(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError("Duplicate JSON field")
    return result


def parse_request(raw):
    if not raw or len(raw) > MAX_BODY:
        raise ValueError("Invalid projection request size")
    value = json.loads(raw, object_pairs_hook=_unique_pairs)
    if (type(value) is not dict or set(value) != {"subject", "apply"}
            or type(value["subject"]) is not str or not SUBJECT.fullmatch(value["subject"])
            or type(value["apply"]) is not bool):
        raise ValueError("Invalid projection request")
    return value["subject"], value["apply"]


def _project_txn(txn, store, subject, apply):
    """No edit branch. The native user insert and native OIDC insert commit together."""
    localpart = "pl_" + subject
    user_id = "@" + localpart + ":" + SERVER
    txn.execute(
        """SELECT name, is_guest, appservice_id, user_type, deactivated, locked, suspended
           FROM users WHERE LOWER(name) = ?""",
        (user_id,),
    )
    users = txn.fetchall()
    txn.execute(
        """SELECT user_id, external_id FROM user_external_ids
           WHERE auth_provider = ? AND (external_id = ? OR user_id = ?)""",
        (PROVIDER, subject, user_id),
    )
    links = txn.fetchall()
    if users or links:
        if (len(users) == 1 and users[0][0] == user_id and not any(users[0][1:])
                and len(links) == 1 and tuple(links[0]) == (user_id, subject)):
            return "present"
        return "conflict"
    if not apply:
        return "missing"
    store._register_user(txn, user_id, None, False, False, None, localpart,
                         False, None, False, False)
    store._record_user_external_id_txn(txn, PROVIDER, subject, user_id)
    return "created"


class Projector:
    def __init__(self, store, mapping_lock, registration):
        self.store = store
        self.mapping_lock = mapping_lock
        self.registration = registration

    async def ensure(self, subject, apply):
        if type(subject) is not str or not SUBJECT.fullmatch(subject) or type(apply) is not bool:
            raise ValueError("Invalid projection request")
        # Same lock and key as native SSO's normal account mapping path.
        async with self.mapping_lock.queue(PROVIDER):
            try:
                self.registration.check_user_id_not_reserved_by_service("@pl_" + subject + ":" + SERVER)
            except SynapseError:
                return "conflict"
            try:
                return await self.store.db_pool.runInteraction(
                    "tavern_account_project", _project_txn, self.store, subject, apply
                )
            except StoreError as exc:
                if exc.errcode != Codes.USER_IN_USE:
                    raise
            except self.store.database_engine.module.IntegrityError:
                pass
            # Unique-constraint failure rolled back the entire transaction. Recheck only.
            status = await self.store.db_pool.runInteraction(
                "tavern_account_project_recheck", _project_txn, self.store, subject, False
            )
            return "present" if status == "present" else "conflict"


class ProvisionResource(DirectServeJsonResource):
    def __init__(self, projector, token):
        super().__init__()
        self.projector = projector
        self.token = b"Bearer " + token

    async def _async_render_POST(self, request):
        request.setHeader(b"Cache-Control", b"no-store")
        headers = request.requestHeaders.getRawHeaders(b"authorization") or []
        if len(headers) != 1 or not hmac.compare_digest(headers[0], self.token):
            respond_with_json(request, 404, {"error": "not_found"})
            return
        try:
            subject, apply = parse_request(request.content.read(MAX_BODY + 1))
        except (ValueError, UnicodeError):
            respond_with_json(request, 400, {"error": "invalid_request"})
            return
        try:
            status = await self.projector.ensure(subject, apply)
        except Exception:
            # Do not expose/log the subject or a native exception with user details.
            respond_with_json(request, 503, {"error": "projection_unavailable"})
            return
        respond_with_json(request, 200, {"status": status})


class TavernAccountProvision:
    @staticmethod
    def parse_config(config):
        if config != {"single_process": True} or type(config.get("single_process")) is not bool:
            raise ValueError("Tavern provisioning requires the dedicated single-process deployment")
        return config

    def __init__(self, config, api):
        self.parse_config(config)
        hs = api._hs
        worker = hs.config.worker
        if (synapse_version != VERSION or hs.hostname != SERVER or worker.worker_app is not None
                or worker.instance_map or hs.config.registration.enable_registration):
            raise ValueError("Tavern provisioning requires the pinned single-process homeserver")
        matches = [p for p in hs.config.oidc.oidc_providers if p.idp_id == PROVIDER]
        if (len(matches) != 1 or matches[0].issuer != ISSUER or matches[0].client_id != AUDIENCE
                or matches[0].pkce_method != "always" or matches[0].allow_existing_users
                or not matches[0].enable_registration or matches[0].attribute_requirements
                or matches[0].user_mapping_provider_class is not JinjaOidcMappingProvider):
            raise ValueError("Tavern OIDC configuration does not match projection")
        mapping = matches[0].user_mapping_provider_config
        for subject in ("42", "9223372036854775807"):
            claims = {"sub": subject, "preferred_username": "different", "name": "Synthetic"}
            if (mapping.localpart_template is None
                    or mapping.localpart_template.render(user=claims).strip() != "pl_" + subject
                    or mapping.subject_template.render(user=claims).strip() != subject):
                raise ValueError("Tavern OIDC mapper does not match native subject projection")
        store = hs.get_datastores().main
        if not all(callable(getattr(store, name, None))
                   for name in ("_register_user", "_record_user_external_id_txn")):
            raise ValueError("Pinned Synapse account transaction hooks unavailable")
        lock = hs.get_sso_handler()._mapping_lock
        projector = Projector(store, lock, hs.get_registration_handler())
        api.register_web_resource(ROUTE, ProvisionResource(projector, read_service_token()))
