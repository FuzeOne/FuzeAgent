# Per-agent environments and terminals

FuzeAgent provisions one persistent Kubernetes Pod for each row in `studio_agents`.
The Pod name is derived from the organization and agent IDs, and the reconciler retries
missing environments every two minutes. Newly created Studio agents are provisioned
immediately.

The default image is based on Ubuntu 24.04 and includes Bash, tmux, Git, curl, jq,
Python/venv, and common command-line utilities. Each Pod has its own Linux namespaces
and Kubernetes cgroup limits. It runs as UID/GID 10001, drops every Linux capability,
disallows privilege escalation, uses a read-only root filesystem, mounts no host path,
does not receive a service-account token, and is selected by an ingress-and-egress
default-deny NetworkPolicy. The environment has no external network access by default.

The writable workspace and temporary files use `emptyDir`. Terminal sessions are kept
in tmux in the Pod. They survive orchestrator restarts and container restarts while the
Pod remains, but workspace files and sessions are lost if Kubernetes deletes or
recreates the Pod. Persistent volumes and snapshot/backup support are not part of this
first version.

The `agent_environment_terminal` MCP tool supports `open`, `list`, `run`, `output`, and
`close`. Its API verifies the agent record and the caller's `Agent:read` or `Agent:deploy`
permission before any terminal operation. A terminal command is arbitrary shell code,
but runs only in that agent's restricted Pod. Long-running commands continue in tmux;
call `output` again to read later output.

The current orchestrator Kubernetes Role already grants pod exec and NetworkPolicy
operations. Production image releases build and pin a separate environment image from
the same commit SHA as the orchestrator and UI.
