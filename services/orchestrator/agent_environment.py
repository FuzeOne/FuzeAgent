"""Persistent, isolated Kubernetes environments for Studio agents.

Each environment is one non-root Pod with its own Linux namespaces and cgroups.
There is no host mount, service-account token, network access, or extra Linux
capability. Terminal sessions live in tmux inside the Pod.
"""

from __future__ import annotations

import asyncio
import hashlib
import logging
import os
import re
from typing import Any, Dict, List, Optional

try:
    from kubernetes import client, config, stream
    from kubernetes.client.rest import ApiException
except ImportError:  # pragma: no cover - exercised in minimal local installs
    client = config = stream = None  # type: ignore[assignment]
    ApiException = Exception  # type: ignore[misc,assignment]

logger = logging.getLogger(__name__)
_TERMINAL_ID = re.compile(r"^[a-zA-Z0-9_-]{1,48}$")


class AgentEnvironmentError(RuntimeError):
    """Base class for environment failures safe to return through the API."""


class AgentEnvironmentUnavailable(AgentEnvironmentError):
    pass


class AgentEnvironmentConflict(AgentEnvironmentError):
    pass


class AgentEnvironmentManager:
    def __init__(self, namespace: Optional[str] = None, image: Optional[str] = None):
        self.namespace = namespace or os.getenv("POD_NAMESPACE", "fuzeagent")
        self.image = image or os.getenv(
            "AGENT_ENVIRONMENT_IMAGE",
            "ghcr.io/fuzeone/fuzeagent-agent-environment:latest",
        )
        self.image_pull_secret = os.getenv(
            "AGENT_ENVIRONMENT_IMAGE_PULL_SECRET", "ghcr-pull-fuzeone"
        )
        self.core = None
        self.network = None
        self._init_client()

    def _init_client(self) -> None:
        if config is None:
            return
        try:
            config.load_incluster_config()
        except Exception:
            try:
                config.load_kube_config()
            except Exception as exc:
                logger.warning(
                    "Agent environment Kubernetes client unavailable: %s",
                    type(exc).__name__,
                )
                return
        self.core = client.CoreV1Api()
        self.network = client.NetworkingV1Api()

    @staticmethod
    def _name(organization_id: str, agent_id: str) -> str:
        key = hashlib.sha256(f"{organization_id}:{agent_id}".encode()).hexdigest()[:20]
        return f"agent-env-{key}"

    @staticmethod
    def _selector(organization_id: str, agent_id: str) -> Dict[str, str]:
        return {
            "app.kubernetes.io/name": "fuzeagent-agent-environment",
            "fuzeagent.io/organization-hash": hashlib.sha256(
                organization_id.encode()
            ).hexdigest()[:12],
            "fuzeagent.io/agent-hash": hashlib.sha256(agent_id.encode()).hexdigest()[
                :12
            ],
        }

    def _require_api(self) -> None:
        if self.core is None or self.network is None:
            raise AgentEnvironmentUnavailable(
                "Kubernetes environment service is unavailable"
            )

    async def ensure_environment(
        self, organization_id: str, agent_id: str
    ) -> Dict[str, Any]:
        self._require_api()
        loop = asyncio.get_running_loop()
        return await loop.run_in_executor(
            None, self._ensure_sync, organization_id, agent_id
        )

    async def get_environment(
        self, organization_id: str, agent_id: str
    ) -> Optional[Dict[str, Any]]:
        self._require_api()
        loop = asyncio.get_running_loop()
        return await loop.run_in_executor(
            None, self._get_sync, organization_id, agent_id
        )

    async def delete_environment(self, organization_id: str, agent_id: str) -> None:
        self._require_api()
        loop = asyncio.get_running_loop()
        await loop.run_in_executor(None, self._delete_sync, organization_id, agent_id)

    def _delete_sync(self, organization_id: str, agent_id: str) -> None:
        name = self._name(organization_id, agent_id)
        labels = self._selector(organization_id, agent_id)
        try:
            pod = self.core.read_namespaced_pod(name=name, namespace=self.namespace)
            if any((pod.metadata.labels or {}).get(k) != v for k, v in labels.items()):
                raise AgentEnvironmentConflict("Environment identity collision")
            self.core.delete_namespaced_pod(name=name, namespace=self.namespace)
        except ApiException as exc:
            if getattr(exc, "status", None) != 404:
                raise AgentEnvironmentUnavailable(
                    "Unable to delete agent environment"
                ) from exc
        try:
            self.network.delete_namespaced_network_policy(
                name=name, namespace=self.namespace
            )
        except ApiException as exc:
            if getattr(exc, "status", None) != 404:
                raise AgentEnvironmentUnavailable(
                    "Unable to delete environment network policy"
                ) from exc

    def _get_sync(
        self, organization_id: str, agent_id: str
    ) -> Optional[Dict[str, Any]]:
        name = self._name(organization_id, agent_id)
        labels = self._selector(organization_id, agent_id)
        try:
            pod = self.core.read_namespaced_pod(name=name, namespace=self.namespace)
            policy = self.network.read_namespaced_network_policy(
                name=name, namespace=self.namespace
            )
        except ApiException as exc:
            if getattr(exc, "status", None) == 404:
                return None
            raise AgentEnvironmentUnavailable(
                "Unable to inspect agent environment"
            ) from exc
        if any((pod.metadata.labels or {}).get(k) != v for k, v in labels.items()):
            raise AgentEnvironmentConflict("Environment identity collision")
        self._validate_network_policy(policy, labels)
        return self._status(pod, policy, organization_id, agent_id)

    def _ensure_sync(self, organization_id: str, agent_id: str) -> Dict[str, Any]:
        name = self._name(organization_id, agent_id)
        labels = self._selector(organization_id, agent_id)
        # Install deny-all before inspecting or creating the pod. A pod must never
        # become schedulable without its isolation policy already in place.
        self._ensure_network_policy(name, labels)
        try:
            pod = self.core.read_namespaced_pod(name=name, namespace=self.namespace)
            if any((pod.metadata.labels or {}).get(k) != v for k, v in labels.items()):
                raise AgentEnvironmentConflict("Environment identity collision")
        except ApiException as exc:
            if getattr(exc, "status", None) != 404:
                raise AgentEnvironmentUnavailable(
                    "Unable to inspect agent environment"
                ) from exc
            pod_spec = {
                "apiVersion": "v1",
                "kind": "Pod",
                "metadata": {
                    "name": name,
                    "namespace": self.namespace,
                    "labels": labels,
                },
                "spec": {
                    "automountServiceAccountToken": False,
                    "hostNetwork": False,
                    "hostPID": False,
                    "hostIPC": False,
                    "shareProcessNamespace": False,
                    "restartPolicy": "Always",
                    "securityContext": {
                        "runAsNonRoot": True,
                        "runAsUser": 10001,
                        "runAsGroup": 10001,
                        "fsGroup": 10001,
                        "seccompProfile": {"type": "RuntimeDefault"},
                    },
                    "imagePullSecrets": [{"name": self.image_pull_secret}],
                    "containers": [
                        {
                            "name": "environment",
                            "image": self.image,
                            "imagePullPolicy": "IfNotPresent",
                            "command": [
                                "/bin/sh",
                                "-c",
                                "mkdir -p /run/agent-tmux /workspace/.home && exec sleep infinity",
                            ],
                            "env": [
                                {"name": "HOME", "value": "/workspace/.home"},
                                {"name": "SHELL", "value": "/bin/bash"},
                                {"name": "TMUX_TMPDIR", "value": "/run/agent-tmux"},
                                {
                                    "name": "PATH",
                                    "value": "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
                                },
                            ],
                            "securityContext": {
                                "allowPrivilegeEscalation": False,
                                "readOnlyRootFilesystem": True,
                                "capabilities": {"drop": ["ALL"]},
                            },
                            "resources": {
                                "requests": {
                                    "cpu": "100m",
                                    "memory": "256Mi",
                                    "ephemeral-storage": "256Mi",
                                },
                                "limits": {
                                    "cpu": "500m",
                                    "memory": "1Gi",
                                    "ephemeral-storage": "2Gi",
                                },
                            },
                            "volumeMounts": [
                                {"name": "workspace", "mountPath": "/workspace"},
                                {"name": "tmp", "mountPath": "/run/agent-tmux"},
                            ],
                        }
                    ],
                    "volumes": [
                        {"name": "workspace", "emptyDir": {"sizeLimit": "4Gi"}},
                        {"name": "tmp", "emptyDir": {"sizeLimit": "1Gi"}},
                    ],
                },
            }
            try:
                pod = self.core.create_namespaced_pod(
                    namespace=self.namespace, body=pod_spec
                )
            except ApiException as create_exc:
                if getattr(create_exc, "status", None) != 409:
                    raise
                pod = self.core.read_namespaced_pod(name=name, namespace=self.namespace)
            if any((pod.metadata.labels or {}).get(k) != v for k, v in labels.items()):
                raise AgentEnvironmentConflict("Environment identity collision")
        policy = self.network.read_namespaced_network_policy(
            name=name, namespace=self.namespace
        )
        return self._status(pod, policy, organization_id, agent_id)

    def _status(
        self, pod: Any, policy: Any, organization_id: str, agent_id: str
    ) -> Dict[str, Any]:
        pod_security = pod.spec.security_context
        container_security = pod.spec.containers[0].security_context
        capabilities = container_security.capabilities
        policy_types = set(policy.spec.policy_types or [])
        network_denied = (
            {"Ingress", "Egress"}.issubset(policy_types)
            and not policy.spec.ingress
            and not policy.spec.egress
        )
        dropped = set(getattr(capabilities, "drop", None) or [])
        return {
            "agentId": agent_id,
            "organizationId": organization_id,
            "podName": pod.metadata.name,
            "image": pod.spec.containers[0].image,
            "phase": getattr(pod.status, "phase", "Unknown"),
            "ready": bool(
                pod.status
                and any(c.ready for c in (pod.status.container_statuses or []))
            ),
            "security": {
                "network": "default-deny" if network_denied else "policy-rules-present",
                "runAsNonRoot": bool(pod_security.run_as_non_root),
                "capabilities": "drop-all" if "ALL" in dropped else "not-all-dropped",
                "serviceAccountToken": pod.spec.automount_service_account_token
                is not False,
                "readOnlyRootFilesystem": bool(
                    container_security.read_only_root_filesystem
                ),
                "hostNamespaces": any(
                    (
                        pod.spec.host_network is True,
                        pod.spec.host_pid is True,
                        pod.spec.host_ipc is True,
                        pod.spec.share_process_namespace is True,
                    )
                ),
                "cgroupLimits": bool(pod.spec.containers[0].resources.limits),
            },
            "workspacePersistence": "pod-lifetime-emptyDir",
        }

    def _ensure_network_policy(self, name: str, labels: Dict[str, str]) -> None:
        self._require_api()
        try:
            policy = self.network.read_namespaced_network_policy(
                name=name, namespace=self.namespace
            )
            self._validate_network_policy(policy, labels)
            return
        except ApiException as exc:
            if getattr(exc, "status", None) != 404:
                raise AgentEnvironmentUnavailable(
                    "Unable to inspect environment network policy"
                ) from exc
            body = {
                "apiVersion": "networking.k8s.io/v1",
                "kind": "NetworkPolicy",
                "metadata": {
                    "name": name,
                    "namespace": self.namespace,
                    "labels": labels,
                },
                "spec": {
                    "podSelector": {"matchLabels": labels},
                    "policyTypes": ["Ingress", "Egress"],
                },
            }
            try:
                self.network.create_namespaced_network_policy(
                    namespace=self.namespace, body=body
                )
            except ApiException as create_exc:
                if getattr(create_exc, "status", None) != 409:
                    raise AgentEnvironmentUnavailable(
                        "Unable to create environment network policy"
                    ) from create_exc
                try:
                    policy = self.network.read_namespaced_network_policy(
                        name=name, namespace=self.namespace
                    )
                except ApiException as read_exc:
                    raise AgentEnvironmentUnavailable(
                        "Unable to verify environment network policy"
                    ) from read_exc
                self._validate_network_policy(policy, labels)

    @staticmethod
    def _validate_network_policy(policy: Any, labels: Dict[str, str]) -> None:
        selector = policy.spec.pod_selector.match_labels or {}
        is_deny_all = (
            selector == labels
            and {"Ingress", "Egress"}.issubset(set(policy.spec.policy_types or []))
            and not policy.spec.ingress
            and not policy.spec.egress
        )
        if not is_deny_all:
            raise AgentEnvironmentConflict(
                "Environment network policy is not an exact default-deny policy"
            )

    async def list_terminals(
        self, organization_id: str, agent_id: str
    ) -> List[Dict[str, str]]:
        env = await self.get_environment(organization_id, agent_id)
        if not env:
            return []
        output, code = await self._exec(
            env["podName"],
            [
                "tmux",
                "list-sessions",
                "-F",
                "#{session_name}|#{session_created}|#{session_attached}",
            ],
        )
        if code not in (0, 1):
            raise AgentEnvironmentUnavailable("Unable to list terminals")
        terminals = []
        for line in output.splitlines():
            parts = line.split("|", 2)
            if parts and _TERMINAL_ID.fullmatch(parts[0]):
                terminals.append(
                    {
                        "id": parts[0],
                        "created": parts[1] if len(parts) > 1 else "",
                        "attached": parts[2] if len(parts) > 2 else "0",
                    }
                )
        return terminals

    async def open_terminal(
        self, organization_id: str, agent_id: str, terminal_id: str
    ) -> Dict[str, Any]:
        self._validate_terminal(terminal_id)
        env = await self.ensure_environment(organization_id, agent_id)
        _, code = await self._exec(
            env["podName"],
            ["tmux", "new-session", "-d", "-s", terminal_id, "-c", "/workspace"],
        )
        if code != 0:
            raise AgentEnvironmentConflict(
                "Terminal already exists or tmux is not ready"
            )
        return {"id": terminal_id, "status": "opened", "podName": env["podName"]}

    async def run_command(
        self, organization_id: str, agent_id: str, terminal_id: str, command: str
    ) -> Dict[str, Any]:
        self._validate_terminal(terminal_id)
        if not command.strip() or len(command) > 8192:
            raise ValueError("Command must contain 1 to 8192 characters")
        env = await self.ensure_environment(organization_id, agent_id)
        _, code = await self._exec(
            env["podName"], ["tmux", "has-session", "-t", terminal_id]
        )
        if code != 0:
            raise AgentEnvironmentError("Terminal not found")
        _, code = await self._exec(
            env["podName"], ["tmux", "send-keys", "-t", terminal_id, "-l", command]
        )
        if code == 0:
            _, code = await self._exec(
                env["podName"], ["tmux", "send-keys", "-t", terminal_id, "Enter"]
            )
        if code != 0:
            raise AgentEnvironmentUnavailable("Unable to send command to terminal")
        await asyncio.sleep(0.35)
        output, _ = await self._exec(
            env["podName"],
            ["tmux", "capture-pane", "-p", "-J", "-t", terminal_id, "-S", "-100"],
        )
        return {
            "terminalId": terminal_id,
            "output": output,
            "note": "Command is running asynchronously; retrieve output again for long-running commands.",
        }

    async def terminal_output(
        self, organization_id: str, agent_id: str, terminal_id: str, lines: int = 100
    ) -> Dict[str, Any]:
        self._validate_terminal(terminal_id)
        env = await self.get_environment(organization_id, agent_id)
        if not env:
            raise AgentEnvironmentError("Agent environment not found")
        output, code = await self._exec(
            env["podName"],
            [
                "tmux",
                "capture-pane",
                "-p",
                "-J",
                "-t",
                terminal_id,
                "-S",
                f"-{max(1, min(lines, 500))}",
            ],
        )
        if code != 0:
            raise AgentEnvironmentError("Terminal not found")
        return {"terminalId": terminal_id, "output": output}

    async def close_terminal(
        self, organization_id: str, agent_id: str, terminal_id: str
    ) -> Dict[str, Any]:
        self._validate_terminal(terminal_id)
        env = await self.ensure_environment(organization_id, agent_id)
        _, code = await self._exec(
            env["podName"], ["tmux", "kill-session", "-t", terminal_id]
        )
        if code != 0:
            raise AgentEnvironmentError("Terminal not found")
        return {"id": terminal_id, "status": "closed"}

    @staticmethod
    def _validate_terminal(terminal_id: str) -> None:
        if not _TERMINAL_ID.fullmatch(terminal_id):
            raise ValueError("Invalid terminal id")

    async def _exec(self, pod_name: str, command: List[str]) -> tuple[str, int]:
        if stream is None or self.core is None:
            raise AgentEnvironmentUnavailable("Kubernetes exec is unavailable")
        loop = asyncio.get_running_loop()

        def execute() -> tuple[str, int]:
            try:
                wrapped_command = [
                    "/bin/sh",
                    "-c",
                    '"$@"; rc=$?; printf "\\n__FUZE_EXIT:%s\\n" "$rc"',
                    "fuze-environment-exec",
                    *command,
                ]
                output = stream.stream(
                    self.core.connect_get_namespaced_pod_exec,
                    pod_name,
                    self.namespace,
                    command=wrapped_command,
                    stderr=True,
                    stdin=False,
                    stdout=True,
                    tty=False,
                    _preload_content=True,
                )
                output = output or ""
                match = re.search(r"(?:^|\n)__FUZE_EXIT:(\d+)\s*$", output)
                if not match:
                    return output, 1
                return output[: match.start()].rstrip(), int(match.group(1))
            except ApiException as exc:
                status = getattr(exc, "status", None)
                if status == 404:
                    return "", 1
                raise AgentEnvironmentUnavailable(
                    "Kubernetes terminal operation failed"
                ) from exc
            except Exception as exc:
                raise AgentEnvironmentUnavailable(
                    "Kubernetes terminal operation failed"
                ) from exc

        return await loop.run_in_executor(None, execute)


agent_environment_manager = AgentEnvironmentManager()
