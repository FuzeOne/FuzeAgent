from types import SimpleNamespace

import pytest
from kubernetes.client.rest import ApiException

from agent_environment import AgentEnvironmentConflict, AgentEnvironmentManager


class FakeNetwork:
    def __init__(self, calls):
        self.calls = calls
        self.policy = None

    def read_namespaced_network_policy(self, **kwargs):
        self.calls.append("read-policy")
        if self.policy is None:
            raise ApiException(status=404)
        return self.policy

    def create_namespaced_network_policy(self, *, body, **kwargs):
        self.calls.append("create-policy")
        self.policy = SimpleNamespace(
            spec=SimpleNamespace(
                pod_selector=SimpleNamespace(
                    match_labels=body["spec"]["podSelector"]["matchLabels"]
                ),
                policy_types=body["spec"]["policyTypes"],
                ingress=None,
                egress=None,
            )
        )
        return self.policy


class FakeCore:
    def __init__(self, calls):
        self.calls = calls
        self.pod = None
        self.body = None

    def read_namespaced_pod(self, **kwargs):
        self.calls.append("read-pod")
        if self.pod is None:
            raise ApiException(status=404)
        return self.pod

    def create_namespaced_pod(self, *, body, **kwargs):
        self.calls.append("create-pod")
        self.body = body
        self.pod = SimpleNamespace(
            metadata=SimpleNamespace(
                name=body["metadata"]["name"], labels=body["metadata"]["labels"]
            ),
            status=SimpleNamespace(phase="Pending", container_statuses=[]),
            spec=SimpleNamespace(
                security_context=SimpleNamespace(run_as_non_root=True),
                containers=[
                    SimpleNamespace(
                        image=body["spec"]["containers"][0]["image"],
                        security_context=SimpleNamespace(
                            read_only_root_filesystem=True,
                            capabilities=SimpleNamespace(drop=["ALL"]),
                        ),
                        resources=SimpleNamespace(
                            limits={"cpu": "500m", "memory": "1Gi"}
                        ),
                    )
                ],
                automount_service_account_token=False,
                host_network=False,
                host_pid=False,
                host_ipc=False,
                share_process_namespace=False,
            ),
        )
        return self.pod


def test_environment_policy_is_created_before_nonroot_pod_with_restricted_spec():
    calls = []
    manager = AgentEnvironmentManager.__new__(AgentEnvironmentManager)
    manager.namespace = "test"
    manager.image = "example.test/agent-env:test"
    registry_ref = "registry"
    manager.image_pull_secret = registry_ref
    manager.core = FakeCore(calls)
    manager.network = FakeNetwork(calls)

    result = manager._ensure_sync("org-a", "agent-a")

    assert calls.index("create-policy") < calls.index("create-pod")
    pod = manager.core.body["spec"]
    assert pod["hostNetwork"] is False
    assert pod["hostPID"] is False
    assert pod["hostIPC"] is False
    assert pod["shareProcessNamespace"] is False
    assert pod["automountServiceAccountToken"] is False
    assert pod["securityContext"]["runAsNonRoot"] is True
    assert pod["securityContext"]["runAsUser"] == 10001
    container = pod["containers"][0]
    assert container["securityContext"]["allowPrivilegeEscalation"] is False
    assert container["securityContext"]["readOnlyRootFilesystem"] is True
    assert container["securityContext"]["capabilities"]["drop"] == ["ALL"]
    assert container["resources"]["limits"]["cpu"] == "500m"
    assert container["resources"]["limits"]["memory"] == "1Gi"
    assert manager.network.policy.spec.policy_types == ["Ingress", "Egress"]
    assert manager.network.policy.spec.ingress is None
    assert manager.network.policy.spec.egress is None
    assert result["ready"] is False
    assert result["security"]["network"] == "default-deny"


def test_environment_identity_is_deterministic_and_scoped_by_org_and_agent():
    first = AgentEnvironmentManager._name("org-a", "agent-a")
    assert first == AgentEnvironmentManager._name("org-a", "agent-a")
    assert first != AgentEnvironmentManager._name("org-b", "agent-a")
    assert first != AgentEnvironmentManager._name("org-a", "agent-b")


def test_terminal_ids_are_constrained():
    AgentEnvironmentManager._validate_terminal("terminal_1")
    with pytest.raises(ValueError):
        AgentEnvironmentManager._validate_terminal("../../etc/passwd")


def test_network_policy_must_select_exact_environment_and_deny_both_directions():
    labels = AgentEnvironmentManager._selector("org-a", "agent-a")
    policy = SimpleNamespace(
        spec=SimpleNamespace(
            pod_selector=SimpleNamespace(match_labels=labels),
            policy_types=["Ingress", "Egress"],
            ingress=None,
            egress=None,
        )
    )
    AgentEnvironmentManager._validate_network_policy(policy, labels)

    policy.spec.pod_selector.match_labels = {**labels, "unmatched": "true"}
    with pytest.raises(AgentEnvironmentConflict, match="exact default-deny"):
        AgentEnvironmentManager._validate_network_policy(policy, labels)

    policy.spec.pod_selector.match_labels = labels
    policy.spec.egress = [SimpleNamespace()]
    with pytest.raises(AgentEnvironmentConflict, match="exact default-deny"):
        AgentEnvironmentManager._validate_network_policy(policy, labels)
