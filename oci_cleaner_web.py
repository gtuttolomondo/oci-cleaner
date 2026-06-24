#!/usr/bin/env python3
"""Local web console for OCI Compartment Cleaner."""

from __future__ import annotations

import argparse
import configparser
import dataclasses
import json
import logging
import mimetypes
import threading
import time
import os
import re
import tempfile
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

from oci_compartment_cleaner import (
    DEFAULT_MAX_PASSES,
    DEFAULT_WAIT_SECONDS,
    CompartmentCleaner,
    LOGGER as CLEANER_LOGGER,
    ResourceRecord,
    import_oci,
    load_config_and_signer,
    oci_default_config_path,
    validate_args,
)


LOGGER = logging.getLogger("oci-cleaner-web")
WEB_ROOT = Path(__file__).resolve().parent / "web"
MAX_JSON_BODY_BYTES = 512 * 1024
CONFIG_UPLOAD_ROOT = Path(tempfile.gettempdir()) / "oci-cleaner-configs"
DEFAULT_SEARCH_LIMIT = 500
DELETE_HISTORY_FILE = Path(
    os.environ.get(
        "OCI_CLEANER_HISTORY_FILE",
        str(Path(__file__).resolve().parent / "delete-history.jsonl"),
    )
)

OPERATION_LOCK = threading.Lock()
JOBS_LOCK = threading.Lock()
HISTORY_LOCK = threading.Lock()
JOBS: dict[str, "CleanerJob"] = {}


@dataclasses.dataclass
class CleanerJob:
    id: str
    options: dict[str, Any]
    status: str = "queued"
    created_at: float = dataclasses.field(default_factory=time.time)
    updated_at: float = dataclasses.field(default_factory=time.time)
    exit_code: int | None = None
    error: str | None = None
    result: dict[str, Any] | None = None
    logs: list[dict[str, Any]] = dataclasses.field(default_factory=list)
    lock: threading.Lock = dataclasses.field(default_factory=threading.Lock, repr=False)

    def append_log(self, message: str, level: str = "INFO") -> None:
        with self.lock:
            self.logs.append(
                {
                    "time": time.time(),
                    "level": level,
                    "message": message,
                }
            )
            self.updated_at = time.time()

    def set_status(self, status: str) -> None:
        with self.lock:
            self.status = status
            self.updated_at = time.time()

    def finish(
        self,
        *,
        status: str,
        exit_code: int | None = None,
        error: str | None = None,
        result: dict[str, Any] | None = None,
    ) -> None:
        with self.lock:
            self.status = status
            self.exit_code = exit_code
            self.error = error
            self.result = result
            self.updated_at = time.time()

    def snapshot(self) -> dict[str, Any]:
        with self.lock:
            return {
                "id": self.id,
                "status": self.status,
                "createdAt": self.created_at,
                "updatedAt": self.updated_at,
                "exitCode": self.exit_code,
                "error": self.error,
                "result": self.result,
                "options": self.options,
                "logs": list(self.logs),
            }


class JobLogHandler(logging.Handler):
    def __init__(self, job: CleanerJob) -> None:
        super().__init__()
        self.job = job

    def emit(self, record: logging.LogRecord) -> None:
        try:
            self.job.append_log(self.format(record), record.levelname)
        except Exception:  # noqa: BLE001 - logging handlers must not break the job.
            self.handleError(record)


def bool_value(value: Any, default: bool = False) -> bool:
    if value is None:
        return default
    if isinstance(value, bool):
        return value
    if isinstance(value, str):
        return value.strip().lower() in {"1", "true", "yes", "on"}
    return bool(value)


def int_value(value: Any, default: int, *, minimum: int | None = None, maximum: int | None = None) -> int:
    try:
        parsed = int(value)
    except (TypeError, ValueError):
        parsed = default
    if minimum is not None:
        parsed = max(minimum, parsed)
    if maximum is not None:
        parsed = min(maximum, parsed)
    return parsed


def text_value(value: Any, default: str = "") -> str:
    if value is None:
        return default
    return str(value).strip()


def system_exit_message(exc: SystemExit) -> str:
    return str(exc.code) if exc.code is not None else "Operation stopped."


def parse_config_metadata(content: str) -> dict[str, Any]:
    parser = configparser.ConfigParser(interpolation=None)
    try:
        parser.read_string(content)
    except configparser.Error as exc:
        raise ValueError(f"Config OCI non valido: {exc}") from exc

    profile_names: list[str] = []
    if parser.defaults():
        profile_names.append("DEFAULT")
    profile_names.extend(parser.sections())
    if not profile_names:
        raise ValueError("Nessun profilo trovato nel config OCI.")

    profiles = []
    for name in profile_names:
        values = parser.defaults() if name == "DEFAULT" else parser[name]
        profiles.append(
            {
                "name": name,
                "region": values.get("region", ""),
                "tenancy": values.get("tenancy", ""),
            }
        )

    selected = "DEFAULT" if "DEFAULT" in profile_names else profile_names[0]
    selected_profile = next((profile for profile in profiles if profile["name"] == selected), profiles[0])
    return {
        "profiles": profiles,
        "selectedProfile": selected_profile["name"],
        "region": selected_profile.get("region", ""),
        "rootCompartmentId": selected_profile.get("tenancy", ""),
    }


def default_config_metadata() -> dict[str, Any]:
    path = Path(oci_default_config_path()).expanduser()
    if not path.is_file():
        return {
            "configFile": str(path),
            "exists": False,
            "profiles": [],
            "selectedProfile": "",
            "region": "",
            "rootCompartmentId": "",
        }
    content = path.read_text(encoding="utf-8")
    metadata = parse_config_metadata(content)
    metadata.update(
        {
            "configFile": str(path),
            "filename": path.name,
            "exists": True,
        }
    )
    return metadata


def save_uploaded_config(filename: str, content: str) -> dict[str, Any]:
    if not content.strip():
        raise ValueError("Il file config selezionato e' vuoto.")

    metadata = parse_config_metadata(content)
    safe_name = re.sub(r"[^A-Za-z0-9._-]+", "_", filename or "config").strip("._")
    if not safe_name:
        safe_name = "config"
    CONFIG_UPLOAD_ROOT.mkdir(mode=0o700, parents=True, exist_ok=True)
    target = CONFIG_UPLOAD_ROOT / f"{uuid.uuid4().hex[:12]}-{safe_name}"
    target.write_text(content, encoding="utf-8")
    os.chmod(target, 0o600)
    metadata.update(
        {
            "configFile": str(target),
            "filename": filename or safe_name,
            "exists": True,
        }
    )
    return metadata


def selected_profile_metadata(args: argparse.Namespace) -> dict[str, str]:
    path = Path(args.config_file).expanduser()
    if not path.is_file():
        return {}
    metadata = parse_config_metadata(path.read_text(encoding="utf-8"))
    profiles = metadata.get("profiles", [])
    for profile in profiles:
        if profile.get("name") == args.profile:
            return {
                "region": str(profile.get("region") or ""),
                "tenancy": str(profile.get("tenancy") or ""),
            }
    return {}


def build_args(payload: dict[str, Any], *, require_compartment: bool) -> argparse.Namespace:
    compartment_id = text_value(payload.get("compartmentId"))
    if require_compartment and not compartment_id:
        raise ValueError("Compartment OCID obbligatorio.")

    auth = text_value(payload.get("auth"), "api-key") or "api-key"
    if auth not in {"api-key", "instance-principal", "resource-principal"}:
        raise ValueError("Metodo di autenticazione non valido.")

    return argparse.Namespace(
        compartment_id=compartment_id,
        config_file=text_value(payload.get("configFile"), oci_default_config_path()) or oci_default_config_path(),
        profile=text_value(payload.get("profile"), "DEFAULT") or "DEFAULT",
        region=text_value(payload.get("region")) or None,
        auth=auth,
        include_child_compartments=bool_value(payload.get("includeChildCompartments")),
        execute=bool_value(payload.get("execute")),
        confirm=text_value(payload.get("confirm")) or None,
        allow_root_tenancy=bool_value(payload.get("allowRootTenancy")),
        max_passes=int_value(payload.get("maxPasses"), DEFAULT_MAX_PASSES, minimum=1),
        wait_seconds=int_value(payload.get("waitSeconds"), DEFAULT_WAIT_SECONDS, minimum=0),
        no_purge_bucket_contents=not bool_value(payload.get("purgeBucketContents"), default=True),
        verbose=bool_value(payload.get("verbose")),
    )


def build_cleaner(args: argparse.Namespace, *, dry_run: bool) -> CompartmentCleaner:
    oci = import_oci()
    config, signer = load_config_and_signer(args, oci)
    return CompartmentCleaner(
        oci=oci,
        config=config,
        signer=signer,
        dry_run=dry_run,
        include_child_compartments=args.include_child_compartments,
        max_passes=args.max_passes,
        wait_seconds=args.wait_seconds,
        purge_bucket_contents=not args.no_purge_bucket_contents,
    )


def build_oci_context(args: argparse.Namespace) -> tuple[Any, dict[str, Any], Any | None]:
    oci = import_oci()
    config, signer = load_config_and_signer(args, oci)
    return oci, config, signer


def signer_tenancy_id(signer: Any | None) -> str:
    if signer is None:
        return ""
    return str(
        getattr(signer, "tenancy_id", None)
        or getattr(signer, "tenant_id", None)
        or getattr(signer, "tenancy", None)
        or ""
    )


def identity_client(oci: Any, config: dict[str, Any], signer: Any | None) -> Any:
    kwargs = {"signer": signer} if signer is not None else {}
    return oci.identity.IdentityClient(config, **kwargs)


def list_compartments_payload(args: argparse.Namespace, payload: dict[str, Any]) -> dict[str, Any]:
    oci, config, signer = build_oci_context(args)
    profile_metadata = selected_profile_metadata(args)
    root_compartment_id = (
        text_value(payload.get("rootCompartmentId"))
        or str(config.get("tenancy") or "")
        or profile_metadata.get("tenancy", "")
        or signer_tenancy_id(signer)
    )
    if not root_compartment_id:
        raise ValueError("Tenancy OCID non trovato nel config selezionato.")

    identity = identity_client(oci, config, signer)
    root_name = "Root tenancy"
    try:
        root_name = getattr(identity.get_tenancy(root_compartment_id).data, "name", None) or root_name
    except Exception as exc:  # noqa: BLE001 - the root OCID is still enough to list child compartments.
        LOGGER.warning("Unable to read tenancy name for %s: %s", root_compartment_id, exc)

    children = oci.pagination.list_call_get_all_results(
        identity.list_compartments,
        root_compartment_id,
        compartment_id_in_subtree=True,
        access_level="ACCESSIBLE",
        lifecycle_state="ACTIVE",
    ).data

    raw_items = [
        {
            "id": root_compartment_id,
            "name": root_name,
            "parentId": "",
            "lifecycleState": "ACTIVE",
            "isRoot": True,
        }
    ]
    for compartment in children or []:
        compartment_id = getattr(compartment, "id", None)
        if not compartment_id:
            continue
        raw_items.append(
            {
                "id": compartment_id,
                "name": getattr(compartment, "name", None) or compartment_id,
                "parentId": getattr(compartment, "compartment_id", None) or root_compartment_id,
                "lifecycleState": getattr(compartment, "lifecycle_state", None) or "",
                "isRoot": False,
            }
        )

    by_id = {item["id"]: item for item in raw_items}
    path_cache: dict[str, str] = {}

    def item_path(item: dict[str, Any]) -> str:
        item_id = item["id"]
        if item_id in path_cache:
            return path_cache[item_id]
        parent = by_id.get(item.get("parentId"))
        if not parent or item.get("isRoot"):
            path = str(item["name"])
        else:
            path = f"{item_path(parent)} / {item['name']}"
        path_cache[item_id] = path
        return path

    compartments = [
        {
            **item,
            "path": item_path(item),
        }
        for item in raw_items
    ]
    compartments.sort(key=lambda item: (not item["isRoot"], item["path"].lower(), item["id"]))
    return {
        "rootCompartmentId": root_compartment_id,
        "region": config.get("region") or profile_metadata.get("region", ""),
        "compartments": compartments,
    }


def list_regions_payload(args: argparse.Namespace, payload: dict[str, Any]) -> dict[str, Any]:
    oci, config, signer = build_oci_context(args)
    profile_metadata = selected_profile_metadata(args)
    root_compartment_id = (
        text_value(payload.get("rootCompartmentId"))
        or str(config.get("tenancy") or "")
        or profile_metadata.get("tenancy", "")
        or signer_tenancy_id(signer)
    )
    if not root_compartment_id:
        raise ValueError("Tenancy OCID non trovato nel config selezionato.")

    identity = identity_client(oci, config, signer)
    subscriptions = identity.list_region_subscriptions(root_compartment_id).data or []
    regions = [
        {
            "name": getattr(subscription, "region_name", None) or "",
            "key": getattr(subscription, "region_key", None) or "",
            "status": getattr(subscription, "status", None) or "",
            "isHomeRegion": bool(getattr(subscription, "is_home_region", False)),
        }
        for subscription in subscriptions
    ]
    regions = [region for region in regions if region["name"]]
    regions.sort(key=lambda item: (not item["isHomeRegion"], item["name"]))
    return {
        "rootCompartmentId": root_compartment_id,
        "region": config.get("region") or profile_metadata.get("region", ""),
        "regions": regions,
    }


def resource_to_dict(cleaner: CompartmentCleaner, resource: ResourceRecord) -> dict[str, Any]:
    metadata = cleaner.resource_metadata(resource)
    return {
        "identifier": resource.identifier,
        "resourceType": resource.resource_type,
        "normalizedType": metadata["normalized_type"],
        "displayName": resource.display_name,
        "compartmentId": resource.compartment_id,
        "lifecycleState": resource.lifecycle_state,
        "availabilityDomain": resource.availability_domain,
        "timeCreated": json_safe(resource.time_created),
        "supported": metadata["supported"],
        "terminal": metadata["terminal"],
        "deletePriority": metadata["delete_priority"],
    }


def json_safe(value: Any) -> Any:
    if hasattr(value, "isoformat"):
        return value.isoformat()
    if isinstance(value, (str, int, float, bool)) or value is None:
        return value
    return str(value)


def inventory_payload(cleaner: CompartmentCleaner, resources: list[ResourceRecord]) -> dict[str, Any]:
    ordered = sorted(
        resources,
        key=lambda item: (
            cleaner.resource_metadata(item)["terminal"],
            cleaner.resource_metadata(item)["delete_priority"],
            item.normalized_type,
            item.display_name.lower(),
            item.identifier,
        ),
    )
    return {
        "summary": cleaner.inventory_summary(resources),
        "resources": [resource_to_dict(cleaner, resource) for resource in ordered],
    }


def resource_matches_lookup(resource: ResourceRecord, lookup: str) -> bool:
    needle = lookup.strip().lower()
    if not needle:
        return False
    identifier = (resource.identifier or "").lower()
    display_name = (resource.display_name or "").lower()
    if needle.startswith("ocid1."):
        return identifier == needle or needle in identifier
    return needle in display_name or needle in identifier


def delete_log_counts(logs: list[dict[str, Any]]) -> dict[str, int]:
    counts = {
        "deleted": 0,
        "alreadyGone": 0,
        "failed": 0,
        "unsupported": 0,
        "dryRun": 0,
    }
    for entry in logs:
        message = str(entry.get("message") or "").lower()
        if "deleted:" in message:
            counts["deleted"] += 1
        elif "already gone:" in message or "already-gone:" in message:
            counts["alreadyGone"] += 1
        elif "unsupported:" in message:
            counts["unsupported"] += 1
        elif "failed:" in message or "failed (retryable):" in message:
            counts["failed"] += 1
        elif "dry-run:" in message:
            counts["dryRun"] += 1
    return counts


def deletion_history_record(job: CleanerJob) -> dict[str, Any] | None:
    snapshot = job.snapshot()
    options = snapshot.get("options") or {}
    if not options.get("execute"):
        return None

    logs = snapshot.get("logs") or []
    counts = delete_log_counts(logs)
    return {
        "id": snapshot.get("id"),
        "status": snapshot.get("status"),
        "createdAt": snapshot.get("createdAt"),
        "updatedAt": snapshot.get("updatedAt"),
        "exitCode": snapshot.get("exitCode"),
        "error": snapshot.get("error"),
        "result": snapshot.get("result") or {},
        "options": options,
        "counts": counts,
        "logs": logs,
    }


def append_delete_history(job: CleanerJob) -> None:
    record = deletion_history_record(job)
    if not record:
        return
    with HISTORY_LOCK:
        DELETE_HISTORY_FILE.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        with DELETE_HISTORY_FILE.open("a", encoding="utf-8") as handle:
            handle.write(json.dumps(record, default=json_safe, separators=(",", ":")))
            handle.write("\n")


def load_delete_history() -> list[dict[str, Any]]:
    if not DELETE_HISTORY_FILE.is_file():
        return []
    records: list[dict[str, Any]] = []
    with HISTORY_LOCK:
        with DELETE_HISTORY_FILE.open("r", encoding="utf-8") as handle:
            for line in handle:
                raw = line.strip()
                if not raw:
                    continue
                try:
                    record = json.loads(raw)
                except json.JSONDecodeError:
                    LOGGER.warning("Skipping malformed delete history row.")
                    continue
                if isinstance(record, dict):
                    records.append(record)
    records.sort(key=lambda item: float(item.get("updatedAt") or item.get("createdAt") or 0), reverse=True)
    return records


def delete_history_list_payload() -> dict[str, Any]:
    records = load_delete_history()
    return {
        "total": len(records),
        "items": [
            {
                key: record.get(key)
                for key in (
                    "id",
                    "status",
                    "createdAt",
                    "updatedAt",
                    "exitCode",
                    "error",
                    "result",
                    "options",
                    "counts",
                )
            }
            for record in records
        ],
    }


def delete_history_detail_payload(history_id: str) -> dict[str, Any] | None:
    for record in load_delete_history():
        if str(record.get("id") or "") == history_id:
            return record
    return None


def public_options(payload: dict[str, Any]) -> dict[str, Any]:
    keys = [
        "compartmentId",
        "rootCompartmentId",
        "auth",
        "profile",
        "configFile",
        "region",
        "includeChildCompartments",
        "deleteMode",
        "execute",
        "allowRootTenancy",
        "maxPasses",
        "waitSeconds",
        "purgeBucketContents",
        "verbose",
    ]
    options = {key: payload.get(key) for key in keys if key in payload}
    selected = selected_resource_ids(payload)
    if selected:
        options["selectedResourceCount"] = len(selected)
    return options


def selected_resource_ids(payload: dict[str, Any]) -> list[str]:
    values = payload.get("selectedResourceIds") or []
    if not isinstance(values, list):
        raise ValueError("La selezione delle risorse deve essere una lista.")
    selected = [text_value(value) for value in values]
    return [identifier for identifier in selected if identifier]


def start_clean_job(payload: dict[str, Any]) -> CleanerJob:
    args = build_args(payload, require_compartment=True)
    validate_args(args)
    delete_mode = text_value(payload.get("deleteMode"), "all") or "all"
    if delete_mode not in {"all", "selected"}:
        raise ValueError("Modalita' delete non valida.")
    if delete_mode == "selected" and not selected_resource_ids(payload):
        raise ValueError("Seleziona almeno una risorsa da cancellare.")

    job = CleanerJob(id=uuid.uuid4().hex[:12], options=public_options(payload))
    with JOBS_LOCK:
        JOBS[job.id] = job

    worker = threading.Thread(target=run_clean_job, args=(job.id, payload), daemon=True)
    worker.start()
    return job


def run_clean_job(job_id: str, payload: dict[str, Any]) -> None:
    with JOBS_LOCK:
        job = JOBS[job_id]

    job.append_log("Job in coda.")
    with OPERATION_LOCK:
        job.set_status("running")
        handler = JobLogHandler(job)
        handler.setFormatter(
            logging.Formatter(
                "%(asctime)s %(levelname)-8s %(message)s",
                datefmt="%H:%M:%S",
            )
        )
        previous_level = CLEANER_LOGGER.level
        args: argparse.Namespace | None = None
        CLEANER_LOGGER.addHandler(handler)
        try:
            args = build_args(payload, require_compartment=True)
            validate_args(args)
            CLEANER_LOGGER.setLevel(logging.DEBUG if args.verbose else logging.INFO)
            dry_run = not args.execute
            if dry_run:
                CLEANER_LOGGER.info("Dry-run mode enabled: no OCI resource will be deleted.")
            else:
                CLEANER_LOGGER.warning("EXECUTE mode enabled: supported resources will be deleted.")

            cleaner = build_cleaner(args, dry_run=dry_run)
            delete_mode = text_value(payload.get("deleteMode"), "all") or "all"
            if delete_mode not in {"all", "selected"}:
                raise ValueError("Modalita' delete non valida.")
            if delete_mode == "selected":
                resource_ids = selected_resource_ids(payload)
                CLEANER_LOGGER.info("Selected delete requested for %s resources.", len(resource_ids))
                exit_code = cleaner.clean_selected(args.compartment_id, resource_ids)
            else:
                exit_code = cleaner.clean(args.compartment_id)
            mode = f"{'execute' if args.execute else 'dry-run'}-{delete_mode}"
            status = "completed" if exit_code == 0 else "needs_attention"
            job.finish(
                status=status,
                exit_code=exit_code,
                result={"mode": mode, "exitCode": exit_code},
            )
        except SystemExit as exc:
            message = system_exit_message(exc)
            job.append_log(message, "ERROR")
            job.finish(status="failed", error=message)
        except Exception as exc:  # noqa: BLE001 - surface OCI/runtime errors to the UI.
            LOGGER.exception("Cleaning job failed")
            job.append_log(str(exc), "ERROR")
            job.finish(status="failed", error=str(exc))
        finally:
            CLEANER_LOGGER.removeHandler(handler)
            CLEANER_LOGGER.setLevel(previous_level)
            try:
                append_delete_history(job)
            except Exception:  # noqa: BLE001 - history must not break the completed job.
                LOGGER.exception("Unable to persist delete history")


class CleanerWebHandler(BaseHTTPRequestHandler):
    server_version = "OCICleanerWeb/1.0"

    def do_GET(self) -> None:  # noqa: N802 - stdlib handler API.
        parsed = urlparse(self.path)
        path = parsed.path

        if path == "/api/health":
            self.write_json(200, {"status": "ok"})
            return

        if path == "/api/config-file/default":
            self.write_json(200, default_config_metadata())
            return

        if path.startswith("/api/clean-jobs/"):
            job_id = path.rsplit("/", 1)[-1]
            with JOBS_LOCK:
                job = JOBS.get(job_id)
            if not job:
                self.write_json(404, {"error": "Job non trovato."})
                return
            self.write_json(200, job.snapshot())
            return

        if path == "/api/delete-history":
            self.write_json(200, delete_history_list_payload())
            return

        if path.startswith("/api/delete-history/"):
            history_id = path.rsplit("/", 1)[-1]
            record = delete_history_detail_payload(history_id)
            if not record:
                self.write_json(404, {"error": "Storico delete non trovato."})
                return
            self.write_json(200, record)
            return

        if path in {"/", "/index.html"}:
            self.serve_static("index.html")
            return

        if path.startswith("/api/"):
            self.write_json(404, {"error": "Endpoint non trovato."})
            return

        self.serve_static(path.lstrip("/"))

    def do_POST(self) -> None:  # noqa: N802 - stdlib handler API.
        parsed = urlparse(self.path)
        try:
            payload = self.read_json_body()
            if parsed.path == "/api/inventory":
                self.handle_inventory(payload)
                return
            if parsed.path == "/api/search":
                self.handle_search(payload)
                return
            if parsed.path == "/api/resource-search":
                self.handle_resource_search(payload)
                return
            if parsed.path == "/api/regions":
                self.handle_regions(payload)
                return
            if parsed.path == "/api/compartments":
                self.handle_compartments(payload)
                return
            if parsed.path == "/api/config-file":
                self.handle_config_file(payload)
                return
            if parsed.path == "/api/clean-jobs":
                job = start_clean_job(payload)
                self.write_json(202, job.snapshot())
                return
            self.write_json(404, {"error": "Endpoint non trovato."})
        except ValueError as exc:
            self.write_json(400, {"error": str(exc)})
        except SystemExit as exc:
            self.write_json(400, {"error": system_exit_message(exc)})
        except Exception as exc:  # noqa: BLE001 - keep the browser response useful.
            LOGGER.exception("Request failed")
            self.write_json(500, {"error": str(exc)})

    def handle_inventory(self, payload: dict[str, Any]) -> None:
        args = build_args(payload, require_compartment=True)
        args.execute = False
        args.confirm = None
        validate_args(args)
        with OPERATION_LOCK:
            cleaner = build_cleaner(args, dry_run=True)
            resources = cleaner.inventory(args.compartment_id)
            response = inventory_payload(cleaner, resources)
        self.write_json(200, response)

    def handle_search(self, payload: dict[str, Any]) -> None:
        query = text_value(payload.get("query"))
        if not query:
            raise ValueError("Query OCI Resource Search obbligatoria.")
        limit = int_value(payload.get("limit"), DEFAULT_SEARCH_LIMIT, minimum=1, maximum=1000)
        args = build_args(payload, require_compartment=False)
        args.execute = False
        with OPERATION_LOCK:
            cleaner = build_cleaner(args, dry_run=True)
            resources = cleaner.structured_search(query, limit=limit)
            response = inventory_payload(cleaner, resources)
        response["query"] = query
        response["limit"] = limit
        self.write_json(200, response)

    def handle_resource_search(self, payload: dict[str, Any]) -> None:
        lookup = text_value(payload.get("lookup"))
        if not lookup:
            raise ValueError("Inserisci OCID o nome della risorsa da cercare.")
        args = build_args(payload, require_compartment=True)
        args.execute = False
        args.confirm = None
        validate_args(args)
        with OPERATION_LOCK:
            cleaner = build_cleaner(args, dry_run=True)
            resources = cleaner.inventory(args.compartment_id)
            matches = [resource for resource in resources if resource_matches_lookup(resource, lookup)]
            response = inventory_payload(cleaner, matches)
        response["lookup"] = lookup
        response["scopeCompartmentId"] = args.compartment_id
        self.write_json(200, response)

    def handle_compartments(self, payload: dict[str, Any]) -> None:
        args = build_args(payload, require_compartment=False)
        with OPERATION_LOCK:
            response = list_compartments_payload(args, payload)
        self.write_json(200, response)

    def handle_regions(self, payload: dict[str, Any]) -> None:
        args = build_args(payload, require_compartment=False)
        with OPERATION_LOCK:
            response = list_regions_payload(args, payload)
        self.write_json(200, response)

    def handle_config_file(self, payload: dict[str, Any]) -> None:
        filename = text_value(payload.get("filename"), "config")
        content = payload.get("content")
        if not isinstance(content, str):
            raise ValueError("Contenuto config mancante.")
        self.write_json(200, save_uploaded_config(filename, content))

    def read_json_body(self) -> dict[str, Any]:
        content_length = int(self.headers.get("Content-Length") or "0")
        if content_length > MAX_JSON_BODY_BYTES:
            raise ValueError("Payload troppo grande.")
        raw_body = self.rfile.read(content_length) if content_length else b"{}"
        if not raw_body:
            return {}
        try:
            parsed = json.loads(raw_body.decode("utf-8"))
        except json.JSONDecodeError as exc:
            raise ValueError("JSON non valido.") from exc
        if not isinstance(parsed, dict):
            raise ValueError("Il payload deve essere un oggetto JSON.")
        return parsed

    def serve_static(self, relative_path: str) -> None:
        target = (WEB_ROOT / relative_path).resolve()
        web_root = WEB_ROOT.resolve()
        try:
            target.relative_to(web_root)
        except ValueError:
            self.write_json(404, {"error": "File non trovato."})
            return
        if not target.is_file():
            self.write_json(404, {"error": "File non trovato."})
            return

        content = target.read_bytes()
        content_type = mimetypes.guess_type(target.name)[0] or "application/octet-stream"
        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(content)))
        self.end_headers()
        self.wfile.write(content)

    def write_json(self, status: int, payload: dict[str, Any]) -> None:
        content = json.dumps(payload, default=json_safe).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(content)))
        self.end_headers()
        self.wfile.write(content)

    def log_message(self, format: str, *args: Any) -> None:
        LOGGER.info("%s - %s", self.client_address[0], format % args)


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Run the local OCI Cleaner web console.")
    parser.add_argument("--host", default="127.0.0.1", help="Host di bind.")
    parser.add_argument("--port", type=int, default=5001, help="Porta HTTP.")
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s %(levelname)-8s %(name)s %(message)s",
        datefmt="%H:%M:%S",
    )
    if not WEB_ROOT.exists():
        raise SystemExit(f"Directory UI non trovata: {WEB_ROOT}")

    server = ThreadingHTTPServer((args.host, args.port), CleanerWebHandler)
    LOGGER.info("OCI Cleaner web console available at http://%s:%s", args.host, args.port)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        LOGGER.info("Stopping web console.")
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
