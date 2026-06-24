#!/usr/bin/env python3
"""Best-effort cleaner for resources in one OCI compartment.

The script is intentionally conservative:
  * dry-run is the default;
  * destructive mode requires both --execute and --confirm <compartment OCID>;
  * root-tenancy cleanup is rejected unless explicitly overridden.

OCI does not provide one universal "delete everything" API. This script uses
Resource Search to discover visible resources and then calls service-specific
delete operations for supported resource types. Unsupported resources are
reported so they can be removed manually or added to the handler registry.
"""

from __future__ import annotations

import argparse
import configparser
import dataclasses
import logging
import os
import re
import sys
import time
import tempfile
from collections import Counter
from pathlib import Path
from typing import Any, Callable


LOGGER = logging.getLogger("oci-compartment-cleaner")

SEARCH_PAGE_LIMIT = 1000
DEFAULT_MAX_PASSES = 5
DEFAULT_WAIT_SECONDS = 20

TERMINAL_STATES = {
    "CANCELED",
    "DELETED",
    "DELETING",
    "FAILED",
    "INACTIVE",
    "TERMINATED",
    "TERMINATING",
}

RETRYABLE_STATUS_CODES = {409, 412, 429, 500, 502, 503, 504}


@dataclasses.dataclass(frozen=True)
class ResourceRecord:
    """Normalized Resource Search item."""

    identifier: str
    resource_type: str
    display_name: str
    compartment_id: str | None
    lifecycle_state: str | None
    availability_domain: str | None
    time_created: Any | None = None

    @property
    def normalized_type(self) -> str:
        return normalize_resource_type(self.resource_type)

    @property
    def label(self) -> str:
        name = self.display_name or "<no display name>"
        state = self.lifecycle_state or "UNKNOWN"
        return f"{self.resource_type} {name} [{state}] {self.identifier}"


@dataclasses.dataclass
class DeleteOutcome:
    status: str
    message: str = ""
    retryable: bool = False


Handler = Callable[[ResourceRecord], DeleteOutcome]


def normalize_resource_type(resource_type: str | None) -> str:
    """Normalize OCI Search resource type names across casing/spelling variants."""

    return re.sub(r"[^a-z0-9]", "", (resource_type or "").lower())


def import_oci() -> Any:
    try:
        import oci  # type: ignore
    except ImportError as exc:
        raise SystemExit(
            "Modulo Python 'oci' non trovato. Installa la dipendenza con:\n"
            "  python3 -m pip install oci"
        ) from exc
    return oci


class CompartmentCleaner:
    def __init__(
        self,
        *,
        oci: Any,
        config: dict[str, Any],
        signer: Any | None,
        dry_run: bool,
        include_child_compartments: bool,
        max_passes: int,
        wait_seconds: int,
        purge_bucket_contents: bool,
    ) -> None:
        self.oci = oci
        self.config = config
        self.signer = signer
        self.dry_run = dry_run
        self.include_child_compartments = include_child_compartments
        self.max_passes = max_passes
        self.wait_seconds = wait_seconds
        self.purge_bucket_contents = purge_bucket_contents
        self._clients: dict[str, Any] = {}
        self._object_namespace: str | None = None
        self.handlers = self._build_handlers()

    def clean(self, compartment_id: str) -> int:
        compartment_ids = self._target_compartment_ids(compartment_id)
        LOGGER.info("Target compartments: %s", ", ".join(compartment_ids))

        if self.dry_run:
            resources = self._list_all_target_resources(compartment_ids)
            self._print_inventory(resources)
            return 0

        final_unsupported: list[ResourceRecord] = []
        final_retryable: list[tuple[ResourceRecord, str]] = []

        for pass_number in range(1, self.max_passes + 1):
            LOGGER.info("Deletion pass %s/%s", pass_number, self.max_passes)
            resources = self._list_all_target_resources(compartment_ids)
            resources = [r for r in resources if not self._is_terminal(r)]
            if not resources:
                LOGGER.info("No active resources remain in the selected scope.")
                return 0

            ordered = sorted(resources, key=self._delete_priority)
            pass_counts: Counter[str] = Counter()
            unsupported: list[ResourceRecord] = []
            retryable: list[tuple[ResourceRecord, str]] = []

            for resource in ordered:
                outcome = self._delete_resource(resource)
                pass_counts[outcome.status] += 1
                if outcome.status == "unsupported":
                    unsupported.append(resource)
                elif outcome.retryable:
                    retryable.append((resource, outcome.message))

            LOGGER.info(
                "Pass %s summary: %s",
                pass_number,
                ", ".join(f"{key}={value}" for key, value in sorted(pass_counts.items())),
            )

            final_unsupported = unsupported
            final_retryable = retryable

            if pass_number < self.max_passes and retryable:
                LOGGER.info("Waiting %ss before the next discovery pass...", self.wait_seconds)
                time.sleep(self.wait_seconds)
            elif unsupported and not retryable:
                break

        if final_unsupported:
            LOGGER.warning("Unsupported resource types still present:")
            for resource in final_unsupported:
                LOGGER.warning("  - %s", resource.label)
        if final_retryable:
            LOGGER.warning("Resources still blocked after retries:")
            for resource, message in final_retryable:
                LOGGER.warning("  - %s :: %s", resource.label, message)
        return 2 if final_unsupported or final_retryable else 0

    def inventory(self, compartment_id: str) -> list[ResourceRecord]:
        """Discover resources in the selected cleaning scope."""

        compartment_ids = self._target_compartment_ids(compartment_id)
        LOGGER.info("Inventory target compartments: %s", ", ".join(compartment_ids))
        return self._list_all_target_resources(compartment_ids)

    def clean_selected(self, compartment_id: str, resource_ids: list[str]) -> int:
        """Delete only the selected resources found in the current target scope."""

        selected_ids = {identifier for identifier in resource_ids if identifier}
        if not selected_ids:
            LOGGER.warning("No resources selected for deletion.")
            return 2

        discovered = self.inventory(compartment_id)
        resources = [resource for resource in discovered if resource.identifier in selected_ids]
        found_ids = {resource.identifier for resource in resources}
        missing_ids = sorted(selected_ids - found_ids)
        if missing_ids:
            LOGGER.warning("Selected resources no longer visible in target scope: %s", len(missing_ids))
            for identifier in missing_ids:
                LOGGER.warning("  - %s", identifier)

        active = [resource for resource in resources if not self._is_terminal(resource)]
        if not active:
            LOGGER.info("No active selected resources found.")
            return 2 if missing_ids else 0

        counts: Counter[str] = Counter()
        unsupported: list[ResourceRecord] = []
        failed: list[tuple[ResourceRecord, str]] = []
        for resource in sorted(active, key=self._delete_priority):
            outcome = self._delete_resource(resource)
            counts[outcome.status] += 1
            if outcome.status == "unsupported":
                unsupported.append(resource)
            elif outcome.status == "failed":
                failed.append((resource, outcome.message))

        LOGGER.info(
            "Selected delete summary: %s",
            ", ".join(f"{key}={value}" for key, value in sorted(counts.items())),
        )
        if unsupported:
            LOGGER.warning("Unsupported selected resources still present:")
            for resource in unsupported:
                LOGGER.warning("  - %s", resource.label)
        if failed:
            LOGGER.warning("Selected resources failed:")
            for resource, message in failed:
                LOGGER.warning("  - %s :: %s", resource.label, message)
        return 2 if missing_ids or unsupported or failed else 0

    def structured_search(self, query: str, *, limit: int = SEARCH_PAGE_LIMIT) -> list[ResourceRecord]:
        """Run an OCI Resource Search structured query and normalize the result."""

        normalized_limit = max(1, min(limit, SEARCH_PAGE_LIMIT))
        details = self.oci.resource_search.models.StructuredSearchDetails(
            query=query,
            type="Structured",
        )
        client = self._client("search")
        resources: list[ResourceRecord] = []
        page = None

        while len(resources) < normalized_limit:
            page_limit = min(SEARCH_PAGE_LIMIT, normalized_limit - len(resources))
            kwargs: dict[str, Any] = {"limit": page_limit}
            if page:
                kwargs["page"] = page
            response = client.search_resources(details, **kwargs)
            for item in getattr(response.data, "items", []) or []:
                record = self._record_from_search_item(item)
                if record:
                    resources.append(record)
            page = response.headers.get("opc-next-page")
            if not page:
                break

        deduped = {resource.identifier: resource for resource in resources}
        LOGGER.info("Structured search returned %s resources", len(deduped))
        return list(deduped.values())

    def resource_metadata(self, resource: ResourceRecord) -> dict[str, Any]:
        """Return derived metadata useful for reports and UIs."""

        return {
            "normalized_type": resource.normalized_type,
            "supported": resource.normalized_type in self.handlers,
            "terminal": self._is_terminal(resource),
            "delete_priority": self._delete_priority(resource)[0],
        }

    def inventory_summary(self, resources: list[ResourceRecord]) -> dict[str, Any]:
        """Summarize support coverage and resource states."""

        active = [resource for resource in resources if not self._is_terminal(resource)]
        terminal = len(resources) - len(active)
        type_counts = Counter(resource.normalized_type for resource in active)
        state_counts = Counter((resource.lifecycle_state or "UNKNOWN").upper() for resource in resources)
        compartment_counts = Counter(resource.compartment_id or "UNKNOWN" for resource in resources)
        supported = sum(count for kind, count in type_counts.items() if kind in self.handlers)
        unsupported = sum(count for kind, count in type_counts.items() if kind not in self.handlers)

        return {
            "total": len(resources),
            "active": len(active),
            "terminal": terminal,
            "supported": supported,
            "unsupported": unsupported,
            "types": [
                {
                    "type": kind,
                    "count": count,
                    "supported": kind in self.handlers,
                }
                for kind, count in sorted(type_counts.items())
            ],
            "states": [
                {"state": state, "count": count}
                for state, count in sorted(state_counts.items())
            ],
            "compartments": [
                {"compartment_id": compartment_id, "count": count}
                for compartment_id, count in sorted(compartment_counts.items())
            ],
        }

    def _client(self, name: str) -> Any:
        if name in self._clients:
            return self._clients[name]

        constructors = {
            "apigateway": lambda: self.oci.apigateway.GatewayClient,
            "apigateway_deployment": lambda: self.oci.apigateway.DeploymentClient,
            "block": lambda: self.oci.core.BlockstorageClient,
            "compute": lambda: self.oci.core.ComputeClient,
            "container": lambda: self.oci.container_engine.ContainerEngineClient,
            "database": lambda: self.oci.database.DatabaseClient,
            "datasafe": lambda: self.oci.data_safe.DataSafeClient,
            "dns": lambda: self.oci.dns.DnsClient,
            "file": lambda: self.oci.file_storage.FileStorageClient,
            "functions": lambda: self.oci.functions.FunctionsManagementClient,
            "identity": lambda: self.oci.identity.IdentityClient,
            "lb": lambda: self.oci.load_balancer.LoadBalancerClient,
            "network": lambda: self.oci.core.VirtualNetworkClient,
            "nlb": lambda: self.oci.network_load_balancer.NetworkLoadBalancerClient,
            "object": lambda: self.oci.object_storage.ObjectStorageClient,
            "ons": lambda: self.oci.ons.NotificationControlPlaneClient,
            "search": lambda: self.oci.resource_search.ResourceSearchClient,
            "stream": lambda: self.oci.streaming.StreamAdminClient,
        }
        if name not in constructors:
            raise KeyError(f"Unknown OCI client key: {name}")

        cls = constructors[name]()
        kwargs = {"signer": self.signer} if self.signer is not None else {}
        self._clients[name] = cls(self.config, **kwargs)
        return self._clients[name]

    def _build_handlers(self) -> dict[str, Handler]:
        handlers: dict[str, Handler] = {}

        def register(
            aliases: list[str],
            client_key: str,
            method_name: str,
            *,
            kwargs: dict[str, Any] | None = None,
        ) -> None:
            for alias in aliases:
                handlers[normalize_resource_type(alias)] = self._simple_delete_handler(
                    client_key,
                    method_name,
                    kwargs=kwargs or {},
                )

        register(["instance"], "compute", "terminate_instance", kwargs={"preserve_boot_volume": False})
        register(["volumeAttachment"], "compute", "detach_volume")
        register(["bootVolumeAttachment"], "compute", "detach_boot_volume")
        register(["vnicAttachment"], "compute", "detach_vnic")
        register(["consoleHistory"], "compute", "delete_console_history")
        register(["instanceConsoleConnection"], "compute", "delete_instance_console_connection")
        register(["image", "customImage"], "compute", "delete_image")

        register(["bootVolume"], "block", "delete_boot_volume")
        register(["volume"], "block", "delete_volume")
        register(["volumeBackup"], "block", "delete_volume_backup")
        register(["bootVolumeBackup"], "block", "delete_boot_volume_backup")
        register(["volumeGroup"], "block", "delete_volume_group")
        register(["volumeGroupBackup"], "block", "delete_volume_group_backup")

        register(["subnet"], "network", "delete_subnet")
        register(["networkSecurityGroup"], "network", "delete_network_security_group")
        register(["internetGateway"], "network", "delete_internet_gateway")
        register(["natGateway"], "network", "delete_nat_gateway")
        register(["serviceGateway"], "network", "delete_service_gateway")
        register(["localPeeringGateway"], "network", "delete_local_peering_gateway")
        register(["remotePeeringConnection"], "network", "delete_remote_peering_connection")
        register(["ipSecConnection"], "network", "delete_ip_sec_connection")
        register(["drgAttachment"], "network", "delete_drg_attachment")
        register(["drg"], "network", "delete_drg")
        register(["cpe"], "network", "delete_cpe")
        register(["publicIp"], "network", "delete_public_ip")
        register(["privateIp"], "network", "delete_private_ip")
        register(["routeTable"], "network", "delete_route_table")
        register(["securityList"], "network", "delete_security_list")
        register(["dhcpOptions"], "network", "delete_dhcp_options")
        register(["vlan"], "network", "delete_vlan")
        register(["vtap"], "network", "delete_vtap")
        register(["captureFilter"], "network", "delete_capture_filter")
        register(["vcn"], "network", "delete_vcn")

        register(["loadBalancer"], "lb", "delete_load_balancer")
        register(["networkLoadBalancer"], "nlb", "delete_network_load_balancer")

        register(["nodePool"], "container", "delete_node_pool")
        register(["cluster"], "container", "delete_cluster")

        register(["autonomousDatabase"], "database", "delete_autonomous_database")
        register(["dbSystem"], "database", "terminate_db_system")
        register(["backup", "databaseBackup"], "database", "delete_backup")

        register(
            [
                "dataSafeMaskPolicyHealthReport",
                "dataSafeMaskingPolicyHealthReport",
                "maskingPolicyHealthReport",
            ],
            "datasafe",
            "delete_masking_policy_health_report",
        )
        register(["dataSafeDiscoveryJob", "discoveryJob"], "datasafe", "delete_discovery_job")
        register(["dataSafeMaskingReport", "maskingReport"], "datasafe", "delete_masking_report")
        register(["dataSafeMaskingPolicy", "maskingPolicy"], "datasafe", "delete_masking_policy")
        register(["dataSafeSensitiveDataModel", "sensitiveDataModel"], "datasafe", "delete_sensitive_data_model")
        register(
            ["dataSafeLibraryMaskingFormat", "libraryMaskingFormat"],
            "datasafe",
            "delete_library_masking_format",
        )

        register(["function"], "functions", "delete_function")
        register(["application"], "functions", "delete_application")

        register(["apiDeployment"], "apigateway_deployment", "delete_deployment")
        register(["apiGateway", "gateway"], "apigateway", "delete_gateway")

        register(["zone", "dnsZone"], "dns", "delete_zone")
        register(["topic"], "ons", "delete_topic")
        register(["stream"], "stream", "delete_stream")
        register(["streamPool"], "stream", "delete_stream_pool")

        register(["export"], "file", "delete_export")
        register(["mountTarget"], "file", "delete_mount_target")
        register(["fileSystem"], "file", "delete_file_system")
        register(["snapshot"], "file", "delete_snapshot")

        handlers[normalize_resource_type("bucket")] = self._delete_bucket
        return handlers

    def _simple_delete_handler(
        self,
        client_key: str,
        method_name: str,
        *,
        kwargs: dict[str, Any],
    ) -> Handler:
        def delete(resource: ResourceRecord) -> DeleteOutcome:
            if self.dry_run:
                return DeleteOutcome("dry-run", f"{client_key}.{method_name}")
            client = self._client(client_key)
            method = getattr(client, method_name)
            method(resource.identifier, **kwargs)
            return DeleteOutcome("deleted", f"{client_key}.{method_name}")

        return delete

    def _delete_bucket(self, resource: ResourceRecord) -> DeleteOutcome:
        bucket_name = self._bucket_name(resource)
        if not bucket_name:
            return DeleteOutcome("failed", "Unable to derive bucket name", retryable=False)

        if self.dry_run:
            detail = "bucket and contents" if self.purge_bucket_contents else "empty bucket only"
            return DeleteOutcome("dry-run", f"object.delete_bucket ({detail})")

        object_client = self._client("object")
        namespace = self._get_object_namespace()
        if self.purge_bucket_contents:
            self._purge_bucket(object_client, namespace, bucket_name)
        object_client.delete_bucket(namespace, bucket_name)
        return DeleteOutcome("deleted", "object.delete_bucket")

    def _bucket_name(self, resource: ResourceRecord) -> str:
        if resource.display_name:
            return resource.display_name
        if "/" in resource.identifier:
            return resource.identifier.rstrip("/").split("/")[-1]
        return resource.identifier

    def _purge_bucket(self, object_client: Any, namespace: str, bucket_name: str) -> None:
        LOGGER.info("Purging bucket contents before bucket delete: %s", bucket_name)
        self._try_bucket_cleanup(
            "pre-authenticated requests",
            self._delete_preauthenticated_requests,
            object_client,
            namespace,
            bucket_name,
        )
        self._try_bucket_cleanup(
            "multipart uploads",
            self._abort_multipart_uploads,
            object_client,
            namespace,
            bucket_name,
        )
        self._try_bucket_cleanup(
            "retention rules",
            self._delete_retention_rules,
            object_client,
            namespace,
            bucket_name,
        )
        self._try_bucket_cleanup(
            "object lifecycle policy",
            lambda client, ns, bucket: client.delete_object_lifecycle_policy(ns, bucket),
            object_client,
            namespace,
            bucket_name,
        )
        self._try_bucket_cleanup(
            "object versions",
            self._delete_object_versions,
            object_client,
            namespace,
            bucket_name,
        )
        self._delete_objects(object_client, namespace, bucket_name)

    def _try_bucket_cleanup(
        self,
        label: str,
        func: Callable[[Any, str, str], None],
        object_client: Any,
        namespace: str,
        bucket_name: str,
    ) -> None:
        try:
            func(object_client, namespace, bucket_name)
        except Exception as exc:  # noqa: BLE001 - bucket cleanup is best-effort.
            if self._is_not_found(exc):
                return
            LOGGER.warning("Bucket cleanup skipped for %s on %s: %s", label, bucket_name, exc)

    def _delete_objects(self, object_client: Any, namespace: str, bucket_name: str) -> None:
        start = None
        while True:
            kwargs = {"start": start} if start else {}
            response = object_client.list_objects(namespace, bucket_name, **kwargs)
            objects = getattr(response.data, "objects", []) or []
            for obj in objects:
                object_name = getattr(obj, "name", None)
                if object_name:
                    LOGGER.info("Deleting object %s/%s", bucket_name, object_name)
                    object_client.delete_object(namespace, bucket_name, object_name)
            start = getattr(response.data, "next_start_with", None)
            if not start:
                break

    def _delete_object_versions(self, object_client: Any, namespace: str, bucket_name: str) -> None:
        if not hasattr(object_client, "list_object_versions"):
            return
        page = None
        while True:
            kwargs = {"page": page} if page else {}
            response = object_client.list_object_versions(namespace, bucket_name, **kwargs)
            versions = getattr(response.data, "items", None)
            if versions is None:
                versions = getattr(response.data, "object_versions", []) or []
            for version in versions:
                object_name = getattr(version, "name", None) or getattr(version, "object_name", None)
                version_id = getattr(version, "version_id", None)
                if object_name and version_id:
                    LOGGER.info("Deleting object version %s/%s (%s)", bucket_name, object_name, version_id)
                    object_client.delete_object(
                        namespace,
                        bucket_name,
                        object_name,
                        version_id=version_id,
                    )
            page = response.headers.get("opc-next-page")
            if not page:
                break

    def _delete_preauthenticated_requests(
        self,
        object_client: Any,
        namespace: str,
        bucket_name: str,
    ) -> None:
        if not hasattr(object_client, "list_preauthenticated_requests"):
            return
        response = object_client.list_preauthenticated_requests(namespace, bucket_name)
        for request in response.data or []:
            request_id = getattr(request, "id", None)
            if request_id:
                LOGGER.info("Deleting pre-authenticated request %s on %s", request_id, bucket_name)
                object_client.delete_preauthenticated_request(namespace, bucket_name, request_id)

    def _abort_multipart_uploads(self, object_client: Any, namespace: str, bucket_name: str) -> None:
        if not hasattr(object_client, "list_multipart_uploads"):
            return
        response = object_client.list_multipart_uploads(namespace, bucket_name)
        for upload in response.data or []:
            object_name = getattr(upload, "object", None) or getattr(upload, "object_name", None)
            upload_id = getattr(upload, "upload_id", None)
            if object_name and upload_id:
                LOGGER.info("Aborting multipart upload %s/%s (%s)", bucket_name, object_name, upload_id)
                object_client.abort_multipart_upload(namespace, bucket_name, object_name, upload_id)

    def _delete_retention_rules(self, object_client: Any, namespace: str, bucket_name: str) -> None:
        if not hasattr(object_client, "list_retention_rules"):
            return
        response = object_client.list_retention_rules(namespace, bucket_name)
        rules = getattr(response.data, "items", None)
        if rules is None:
            rules = response.data or []
        for rule in rules:
            rule_id = getattr(rule, "id", None)
            if rule_id:
                LOGGER.info("Deleting retention rule %s on %s", rule_id, bucket_name)
                object_client.delete_retention_rule(namespace, bucket_name, rule_id)

    def _get_object_namespace(self) -> str:
        if self._object_namespace is None:
            self._object_namespace = self._client("object").get_namespace().data
        return self._object_namespace

    def _delete_resource(self, resource: ResourceRecord) -> DeleteOutcome:
        handler = self.handlers.get(resource.normalized_type)
        if handler is None:
            LOGGER.warning("Unsupported: %s", resource.label)
            return DeleteOutcome("unsupported", "No delete handler registered", retryable=False)

        try:
            outcome = handler(resource)
            LOGGER.info("%s: %s (%s)", outcome.status, resource.label, outcome.message)
            return outcome
        except Exception as exc:  # noqa: BLE001 - classify OCI SDK exceptions at runtime.
            if self._is_not_found(exc):
                LOGGER.info("already gone: %s", resource.label)
                return DeleteOutcome("already-gone", str(exc), retryable=False)

            retryable = self._is_retryable(exc)
            level = logging.WARNING if retryable else logging.ERROR
            LOGGER.log(level, "failed%s: %s :: %s", " (retryable)" if retryable else "", resource.label, exc)
            return DeleteOutcome("failed", str(exc), retryable=retryable)

    def _list_all_target_resources(self, compartment_ids: list[str]) -> list[ResourceRecord]:
        resources: list[ResourceRecord] = []
        for compartment_id in compartment_ids:
            resources.extend(self._search_compartment(compartment_id))
        deduped = {resource.identifier: resource for resource in resources}
        return list(deduped.values())

    def _search_compartment(self, compartment_id: str) -> list[ResourceRecord]:
        query = f"query all resources where compartmentId = '{compartment_id}'"
        details = self.oci.resource_search.models.StructuredSearchDetails(
            query=query,
            type="Structured",
        )
        client = self._client("search")
        resources: list[ResourceRecord] = []
        page = None
        while True:
            kwargs = {"limit": SEARCH_PAGE_LIMIT}
            if page:
                kwargs["page"] = page
            response = client.search_resources(details, **kwargs)
            for item in getattr(response.data, "items", []) or []:
                record = self._record_from_search_item(item)
                if record:
                    resources.append(record)
            page = response.headers.get("opc-next-page")
            if not page:
                break
        LOGGER.info("Discovered %s resources in compartment %s", len(resources), compartment_id)
        return resources

    def _record_from_search_item(self, item: Any) -> ResourceRecord | None:
        identifier = getattr(item, "identifier", None)
        resource_type = getattr(item, "resource_type", None)
        if not identifier or not resource_type:
            return None
        return ResourceRecord(
            identifier=identifier,
            resource_type=resource_type,
            display_name=getattr(item, "display_name", None) or "",
            compartment_id=getattr(item, "compartment_id", None),
            lifecycle_state=getattr(item, "lifecycle_state", None),
            availability_domain=getattr(item, "availability_domain", None),
            time_created=getattr(item, "time_created", None),
        )

    def _target_compartment_ids(self, compartment_id: str) -> list[str]:
        if not self.include_child_compartments:
            return [compartment_id]

        identity = self._client("identity")
        children = self.oci.pagination.list_call_get_all_results(
            identity.list_compartments,
            compartment_id,
            compartment_id_in_subtree=True,
            access_level="ACCESSIBLE",
            lifecycle_state="ACTIVE",
        ).data
        child_ids = [child.id for child in children if getattr(child, "id", None)]
        # Children first helps when a parent VCN-like dependency is discovered late.
        return list(reversed(child_ids)) + [compartment_id]

    def _print_inventory(self, resources: list[ResourceRecord]) -> None:
        active = [resource for resource in resources if not self._is_terminal(resource)]
        if not active:
            LOGGER.info("No active resources found.")
            return

        counts = Counter(resource.normalized_type for resource in active)
        supported = sum(count for kind, count in counts.items() if kind in self.handlers)
        unsupported = sum(count for kind, count in counts.items() if kind not in self.handlers)

        LOGGER.info("Active resources found: %s supported, %s unsupported", supported, unsupported)
        for kind, count in sorted(counts.items()):
            marker = "supported" if kind in self.handlers else "unsupported"
            LOGGER.info("  %-32s %4s  %s", kind, count, marker)
        LOGGER.info("Dry-run only. Re-run with --execute --confirm <compartment OCID> to delete.")

    def _is_terminal(self, resource: ResourceRecord) -> bool:
        state = (resource.lifecycle_state or "").upper()
        return state in TERMINAL_STATES

    def _is_not_found(self, exc: Exception) -> bool:
        return getattr(exc, "status", None) == 404

    def _is_retryable(self, exc: Exception) -> bool:
        return getattr(exc, "status", None) in RETRYABLE_STATUS_CODES

    def _delete_priority(self, resource: ResourceRecord) -> tuple[int, str]:
        priorities = {
            "apideployment": 10,
            "function": 10,
            "loadbalancer": 20,
            "networkloadbalancer": 20,
            "application": 25,
            "apigateway": 25,
            "gateway": 25,
            "nodepool": 30,
            "cluster": 35,
            "instance": 40,
            "vnicattachment": 45,
            "volumeattachment": 45,
            "bootvolumeattachment": 45,
            "datasafemaskpolicyhealthreport": 46,
            "datasafemaskingpolicyhealthreport": 46,
            "maskingpolicyhealthreport": 46,
            "datasafemaskingreport": 46,
            "maskingreport": 46,
            "datasafediscoveryjob": 47,
            "discoveryjob": 47,
            "datasafemaskingpolicy": 48,
            "maskingpolicy": 48,
            "datasafesensitivedatamodel": 49,
            "sensitivedatamodel": 49,
            "datasafelibrarymaskingformat": 49,
            "librarymaskingformat": 49,
            "dbsystem": 50,
            "autonomousdatabase": 50,
            "bucket": 60,
            "stream": 65,
            "topic": 65,
            "backup": 70,
            "databasebackup": 70,
            "volumegroupbackup": 75,
            "volumegroup": 80,
            "bootvolumebackup": 85,
            "volumebackup": 85,
            "bootvolume": 90,
            "volume": 90,
            "mounttarget": 100,
            "export": 105,
            "snapshot": 110,
            "filesystem": 115,
            "privateip": 130,
            "publicip": 130,
            "subnet": 150,
            "networksecuritygroup": 160,
            "ipsecconnection": 170,
            "localpeeringgateway": 170,
            "remotepeeringconnection": 170,
            "drgattachment": 175,
            "internetgateway": 180,
            "natgateway": 180,
            "servicegateway": 180,
            "routetable": 190,
            "securitylist": 190,
            "dhcpoptions": 190,
            "cpe": 195,
            "drg": 200,
            "vlan": 210,
            "vtap": 210,
            "capturefilter": 220,
            "vcn": 250,
            "zone": 260,
            "dnszone": 260,
            "streampool": 270,
            "consolehistory": 280,
            "instanceconsoleconnection": 280,
            "image": 300,
            "customimage": 300,
        }
        return (priorities.get(resource.normalized_type, 500), resource.label)


def load_config_and_signer(args: argparse.Namespace, oci: Any) -> tuple[dict[str, Any], Any | None]:
    if args.auth == "instance-principal":
        signer = oci.auth.signers.InstancePrincipalsSecurityTokenSigner()
        config = {"region": args.region or signer.region}
        return config, signer

    if args.auth == "resource-principal":
        signer = oci.auth.signers.get_resource_principals_signer()
        region = args.region or os.environ.get("OCI_RESOURCE_PRINCIPAL_REGION")
        if not region:
            raise SystemExit("--region is required when resource principal auth does not expose a region.")
        return {"region": region}, signer

    config_file = normalized_oci_config_file(args.config_file)
    config = oci.config.from_file(file_location=config_file, profile_name=args.profile)
    if args.region:
        config["region"] = args.region
    return config, None


def normalized_oci_config_file(config_file: str) -> str:
    """Resolve relative key_file entries before the OCI SDK validates the config."""

    source = Path(config_file).expanduser()
    if not source.is_file():
        return str(source)

    parser = configparser.ConfigParser(interpolation=None)
    read_files = parser.read(source)
    if not read_files:
        return str(source)

    changed = False

    def resolve_key_file(value: str) -> str:
        nonlocal changed
        expanded = Path(os.path.expanduser(value))
        if expanded.is_absolute():
            return str(expanded)
        for base in (source.parent, Path.home() / ".oci", Path.cwd()):
            candidate = (base / expanded).expanduser()
            if candidate.is_file():
                changed = True
                return str(candidate.resolve())
        return value

    default_key_file = parser.defaults().get("key_file")
    if default_key_file:
        parser["DEFAULT"]["key_file"] = resolve_key_file(default_key_file)

    for section in parser.sections():
        key_file = parser[section].get("key_file")
        if key_file:
            parser[section]["key_file"] = resolve_key_file(key_file)

    if not changed:
        return str(source)

    target_dir = Path(tempfile.gettempdir()) / "oci-cleaner-normalized-configs"
    target_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile("w", encoding="utf-8", dir=target_dir, delete=False) as handle:
        parser.write(handle)
        target = handle.name
    os.chmod(target, 0o600)
    return target


def parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Delete supported OCI resources from a specific compartment.",
        formatter_class=argparse.ArgumentDefaultsHelpFormatter,
    )
    parser.add_argument("--compartment-id", required=True, help="OCID del compartment da svuotare.")
    parser.add_argument("--config-file", default=oci_default_config_path(), help="Path del file config OCI.")
    parser.add_argument("--profile", default="DEFAULT", help="Profilo OCI config da usare.")
    parser.add_argument("--region", help="Override della region OCI.")
    parser.add_argument(
        "--auth",
        choices=["api-key", "instance-principal", "resource-principal"],
        default="api-key",
        help="Metodo di autenticazione.",
    )
    parser.add_argument(
        "--include-child-compartments",
        action="store_true",
        help="Include anche i compartment figli accessibili.",
    )
    parser.add_argument(
        "--execute",
        action="store_true",
        help="Esegue davvero le cancellazioni. Senza questa opzione lo script fa solo dry-run.",
    )
    parser.add_argument(
        "--confirm",
        help="Deve essere uguale al compartment OCID quando usi --execute.",
    )
    parser.add_argument(
        "--allow-root-tenancy",
        action="store_true",
        help=argparse.SUPPRESS,
    )
    parser.add_argument(
        "--max-passes",
        type=int,
        default=DEFAULT_MAX_PASSES,
        help="Numero massimo di passate di discover/delete per gestire dipendenze e delete asincrone.",
    )
    parser.add_argument(
        "--wait-seconds",
        type=int,
        default=DEFAULT_WAIT_SECONDS,
        help="Attesa tra una passata e la successiva.",
    )
    parser.add_argument(
        "--no-purge-bucket-contents",
        action="store_true",
        help="Non svuota i bucket Object Storage prima di eliminarli.",
    )
    parser.add_argument("-v", "--verbose", action="store_true", help="Log più dettagliato.")
    return parser.parse_args(argv)


def oci_default_config_path() -> str:
    return os.path.join(os.path.expanduser("~"), ".oci", "config")


def validate_args(args: argparse.Namespace) -> None:
    if args.max_passes < 1:
        raise SystemExit("--max-passes deve essere >= 1.")
    if args.wait_seconds < 0:
        raise SystemExit("--wait-seconds deve essere >= 0.")
    if args.execute and args.confirm != args.compartment_id:
        raise SystemExit(
            "Per eseguire cancellazioni reali devi passare:\n"
            f"  --execute --confirm {args.compartment_id}"
        )


def configure_logging(verbose: bool) -> None:
    level = logging.DEBUG if verbose else logging.INFO
    logging.basicConfig(
        level=level,
        format="%(asctime)s %(levelname)-8s %(message)s",
        datefmt="%H:%M:%S",
    )


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv or sys.argv[1:])
    validate_args(args)
    configure_logging(args.verbose)

    oci = import_oci()
    config, signer = load_config_and_signer(args, oci)
    dry_run = not args.execute

    if dry_run:
        LOGGER.info("Dry-run mode enabled: no OCI resource will be deleted.")
    else:
        LOGGER.warning("EXECUTE mode enabled: supported resources will be deleted.")

    cleaner = CompartmentCleaner(
        oci=oci,
        config=config,
        signer=signer,
        dry_run=dry_run,
        include_child_compartments=args.include_child_compartments,
        max_passes=args.max_passes,
        wait_seconds=args.wait_seconds,
        purge_bucket_contents=not args.no_purge_bucket_contents,
    )
    return cleaner.clean(args.compartment_id)


if __name__ == "__main__":
    raise SystemExit(main())
