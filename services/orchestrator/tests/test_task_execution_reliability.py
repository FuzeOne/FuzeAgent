"""Regression tests for task start, polling, and terminal status reliability."""

import asyncio
from contextlib import asynccontextmanager
from datetime import datetime
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock, patch

import pytest

from services.orchestrator.database import DatabaseManager
from services.orchestrator.task_execution_engine import (
    ExecutionContext,
    ExecutionStep,
    StaleExecutionEpochError,
    TaskExecutionEngine,
    TaskIteration,
    TaskStatus,
)


def _engine_without_services():
    engine = TaskExecutionEngine.__new__(TaskExecutionEngine)
    engine.active_executions = {}
    engine._starting_tasks = set()
    engine._execution_leases = {}
    engine._acquire_task_execution_lease = AsyncMock(return_value=True)
    engine._release_task_execution_lease = AsyncMock()
    engine._claim_task_execution_start = AsyncMock(return_value=True)
    engine._update_task_status = AsyncMock()
    return engine


@pytest.mark.unit
@pytest.mark.asyncio
async def test_concurrent_task_starts_create_only_one_execution():
    engine = _engine_without_services()
    task_data_loaded = asyncio.Event()
    allow_task_load = asyncio.Event()
    engine._get_task_data = AsyncMock(
        side_effect=asyncio_wait_for_task_data(task_data_loaded, allow_task_load)
    )
    engine._get_agent_data = AsyncMock(return_value={"id": "agent-1"})

    first_start = asyncio.create_task(engine.start_task_execution("task-1"))
    await task_data_loaded.wait()

    duplicate_result = await engine.start_task_execution("task-1")
    assert duplicate_result["execution_started"] is False
    assert duplicate_result["status"] == TaskStatus.PENDING.value

    allow_task_load.set()
    first_result = await first_start

    assert first_result["execution_started"] is True
    assert len(engine.active_executions) == 1
    engine._get_task_data.assert_awaited_once_with("task-1")
    engine._claim_task_execution_start.assert_awaited_once_with("task-1")


def asyncio_wait_for_task_data(task_data_loaded, allow_task_load):
    async def load_task(_task_id):
        task_data_loaded.set()
        await allow_task_load.wait()
        return {"id": "task-1", "assigned_to": "agent-1", "status": "pending"}

    return load_task


@pytest.mark.unit
@pytest.mark.asyncio
@pytest.mark.parametrize("terminal_status", ["completed", "failed", "cancelled"])
async def test_terminal_persisted_task_is_not_restarted(terminal_status):
    engine = _engine_without_services()
    engine._get_task_data = AsyncMock(
        return_value={
            "id": "task-1",
            "assigned_to": "agent-1",
            "status": terminal_status,
            "result": {"error": "previous outcome"},
        }
    )
    engine._get_agent_data = AsyncMock()

    result = await engine.start_task_execution("task-1")

    assert result["status"] == terminal_status
    assert result["execution_started"] is False
    assert result["result"] == {"error": "previous outcome"}
    assert engine.active_executions == {}
    engine._get_agent_data.assert_not_awaited()


@pytest.mark.unit
@pytest.mark.asyncio
async def test_interrupted_task_can_be_restarted_after_startup_reconciliation():
    engine = _engine_without_services()
    engine._claim_task_execution_start.return_value = 9
    engine._get_task_data = AsyncMock(
        return_value={
            "id": "task-1",
            "assigned_to": "agent-1",
            "status": "failed",
            "result": {"recoverable": True, "restart_from_beginning": True},
        }
    )
    engine._get_agent_data = AsyncMock(return_value={"id": "agent-1"})

    result = await engine.start_task_execution("task-1")

    assert result["execution_started"] is True
    assert result["status"] == TaskStatus.PENDING.value
    engine._claim_task_execution_start.assert_awaited_once_with("task-1")
    assert engine.active_executions["task-1"].execution_epoch == 9


@pytest.mark.unit
@pytest.mark.asyncio
async def test_startup_marks_only_inflight_tasks_as_recoverable_interrupted():
    engine = _engine_without_services()
    mock_conn = AsyncMock()
    mock_conn.fetch.return_value = [
        {"id": "task-1"},
        {"id": "task-2"},
        {"id": "task-3"},
    ]

    @asynccontextmanager
    async def fake_connection():
        yield mock_conn

    with (
        patch(
            "services.orchestrator.task_execution_engine.get_db_connection",
            fake_connection,
        ),
        patch.object(
            DatabaseManager,
            "mark_task_execution_interrupted",
            new_callable=AsyncMock,
            return_value=True,
        ) as mark_interrupted,
    ):
        await engine._recover_interrupted_tasks()

    query = mock_conn.fetch.await_args.args[0]
    assert "status = 'pending'" in query
    assert "result->>'execution_requested' = 'true'" in query
    assert "'waiting_for_human'" in query
    assert mark_interrupted.await_count == 3
    assert engine._release_task_execution_lease.await_count == 3
    assert [call.args for call in mark_interrupted.await_args_list] == [
        ("task-1",),
        ("task-2",),
        ("task-3",),
    ]


@pytest.mark.unit
@pytest.mark.asyncio
async def test_execution_start_marker_is_persisted_before_worker_context_is_visible():
    engine = _engine_without_services()
    engine._get_task_data = AsyncMock(
        return_value={"id": "task-1", "assigned_to": "agent-1", "status": "pending"}
    )
    engine._get_agent_data = AsyncMock(return_value={"id": "agent-1"})

    async def persist_marker(task_id):
        assert engine.active_executions == {}
        assert task_id == "task-1"
        return True

    engine._claim_task_execution_start.side_effect = persist_marker

    result = await engine.start_task_execution("task-1")

    assert result["execution_started"] is True
    assert set(engine.active_executions) == {"task-1"}


@pytest.mark.unit
@pytest.mark.asyncio
async def test_pending_task_is_not_reconciled_without_durable_execution_marker():
    engine = _engine_without_services()
    mock_conn = AsyncMock()
    mock_conn.fetch.return_value = []

    @asynccontextmanager
    async def fake_connection():
        yield mock_conn

    with (
        patch(
            "services.orchestrator.task_execution_engine.get_db_connection",
            fake_connection,
        ),
        patch.object(
            DatabaseManager,
            "mark_task_execution_interrupted",
            new_callable=AsyncMock,
            return_value=True,
        ) as mark_interrupted,
    ):
        await engine._recover_interrupted_tasks()

    query = mock_conn.fetch.await_args.args[0]
    assert "status = 'pending'" in query
    assert "result->>'execution_requested' = 'true'" in query
    mark_interrupted.assert_not_awaited()


@pytest.mark.unit
@pytest.mark.asyncio
async def test_startup_skips_task_owned_by_another_orchestrator():
    engine = _engine_without_services()
    engine._acquire_task_execution_lease = AsyncMock(return_value=False)
    mock_conn = AsyncMock()
    mock_conn.fetch.return_value = [{"id": "task-owned-elsewhere"}]

    @asynccontextmanager
    async def fake_connection():
        yield mock_conn

    with (
        patch(
            "services.orchestrator.task_execution_engine.get_db_connection",
            fake_connection,
        ),
        patch.object(
            DatabaseManager,
            "mark_task_execution_interrupted",
            new_callable=AsyncMock,
        ) as mark_interrupted,
    ):
        await engine._recover_interrupted_tasks()

    engine._acquire_task_execution_lease.assert_awaited_once_with(
        "task-owned-elsewhere"
    )
    mark_interrupted.assert_not_awaited()
    engine._release_task_execution_lease.assert_not_awaited()


@pytest.mark.unit
@pytest.mark.asyncio
async def test_periodic_recovery_skips_task_owned_by_this_engine():
    engine = _engine_without_services()
    engine.active_executions["task-1"] = SimpleNamespace()
    mock_conn = AsyncMock()
    mock_conn.fetch.return_value = [{"id": "task-1"}]

    @asynccontextmanager
    async def fake_connection():
        yield mock_conn

    with (
        patch(
            "services.orchestrator.task_execution_engine.get_db_connection",
            fake_connection,
        ),
        patch.object(
            DatabaseManager,
            "mark_task_execution_interrupted",
            new_callable=AsyncMock,
        ) as mark_interrupted,
    ):
        await engine._recover_interrupted_tasks()

    engine._acquire_task_execution_lease.assert_not_awaited()
    mark_interrupted.assert_not_awaited()


@pytest.mark.unit
@pytest.mark.asyncio
async def test_task_start_returns_without_execution_when_another_owner_holds_lease():
    engine = _engine_without_services()
    engine._acquire_task_execution_lease = AsyncMock(return_value=False)
    engine._get_task_data = AsyncMock(
        return_value={"id": "task-1", "assigned_to": "agent-1", "status": "pending"}
    )
    engine._get_agent_data = AsyncMock()

    result = await engine.start_task_execution("task-1")

    assert result["execution_started"] is False
    assert result["status"] == "pending"
    engine._get_agent_data.assert_not_awaited()
    engine._update_task_status.assert_not_awaited()
    engine._release_task_execution_lease.assert_not_awaited()


@pytest.mark.unit
@pytest.mark.asyncio
async def test_task_execution_lease_connection_stays_open_until_release():
    engine = _engine_without_services()
    del engine._acquire_task_execution_lease
    del engine._release_task_execution_lease
    mock_conn = AsyncMock()
    mock_conn.fetchval.return_value = True
    connection_closed = []

    @asynccontextmanager
    async def fake_connection():
        try:
            yield mock_conn
        finally:
            connection_closed.append(True)

    with patch(
        "services.orchestrator.task_execution_engine.get_db_connection",
        fake_connection,
    ):
        acquired = await engine._acquire_task_execution_lease("task-1")
        assert acquired is True
        assert connection_closed == []
        mock_conn.fetchval.assert_awaited_once_with(
            "SELECT pg_try_advisory_lock("
            "hashtextextended(($1::uuid)::text, 271828183))",
            "task-1",
        )

        await engine._release_task_execution_lease("task-1")

    assert connection_closed == [True]
    assert engine._execution_leases == {}


@pytest.mark.unit
@pytest.mark.asyncio
async def test_cancelled_task_lease_acquisition_closes_its_connection():
    engine = _engine_without_services()
    del engine._acquire_task_execution_lease
    del engine._release_task_execution_lease
    mock_conn = AsyncMock()
    lease_query_started = asyncio.Event()
    connection_closed = []

    async def wait_for_cancel(*_args):
        lease_query_started.set()
        await asyncio.Future()

    mock_conn.fetchval.side_effect = wait_for_cancel

    @asynccontextmanager
    async def fake_connection():
        try:
            yield mock_conn
        finally:
            connection_closed.append(True)

    with patch(
        "services.orchestrator.task_execution_engine.get_db_connection",
        fake_connection,
    ):
        acquire = asyncio.create_task(engine._acquire_task_execution_lease("task-1"))
        await lease_query_started.wait()
        acquire.cancel()
        with pytest.raises(asyncio.CancelledError):
            await acquire

    assert connection_closed == [True]
    assert engine._execution_leases == {}


@pytest.mark.unit
@pytest.mark.asyncio
async def test_task_claim_database_error_does_not_erase_recoverable_retry_state():
    engine = _engine_without_services()
    engine._get_task_data = AsyncMock(
        return_value={
            "id": "task-1",
            "assigned_to": "agent-1",
            "status": "failed",
            "result": {"recoverable": True, "restart_from_beginning": True},
        }
    )
    engine._get_agent_data = AsyncMock(return_value={"id": "agent-1"})
    engine._claim_task_execution_start.side_effect = RuntimeError("database timeout")

    with pytest.raises(RuntimeError, match="database timeout"):
        await engine.start_task_execution("task-1")

    engine._update_task_status.assert_not_awaited()
    engine._release_task_execution_lease.assert_awaited_once_with("task-1")
    assert engine.active_executions == {}


@pytest.mark.unit
@pytest.mark.asyncio
async def test_graceful_shutdown_marks_active_task_recoverable_before_cleanup():
    engine = _engine_without_services()
    engine.running = True
    engine.worker_tasks = []
    engine._cleanup_execution = AsyncMock()
    execution = ExecutionContext(
        task_id="task-1",
        agent_id="agent-1",
        task_data={},
        agent_data={},
        sandbox=None,
        git_manager=None,
        claude_wrapper=None,
        current_iteration=0,
        iterations=[],
        status=TaskStatus.EXECUTING,
        started_at=datetime.now(),
        completed_at=None,
        result=None,
        error=None,
    )
    engine.active_executions["task-1"] = execution

    await engine.stop()

    engine._update_task_status.assert_awaited_once_with(
        "task-1",
        TaskStatus.FAILED,
        result={
            "error": "Execution was interrupted by an orchestrator shutdown.",
            "recoverable": True,
            "restart_from_beginning": True,
        },
    )
    assert execution.status == TaskStatus.FAILED
    engine._cleanup_execution.assert_awaited_once_with("task-1")


@pytest.mark.unit
@pytest.mark.asyncio
async def test_shutdown_releases_task_lease_when_persisting_interruption_fails():
    engine = _engine_without_services()
    engine.running = True
    engine.worker_tasks = []
    engine.sandbox_manager = SimpleNamespace()
    engine.file_operations_engines = {}
    engine.claude_sdk_managers = {}
    engine._update_task_status.side_effect = RuntimeError("database unavailable")
    execution = ExecutionContext(
        task_id="task-1",
        agent_id="agent-1",
        task_data={},
        agent_data={},
        sandbox=None,
        git_manager=None,
        claude_wrapper=None,
        current_iteration=0,
        iterations=[],
        status=TaskStatus.EXECUTING,
        started_at=datetime.now(),
        completed_at=None,
        result=None,
        error=None,
    )
    engine.active_executions["task-1"] = execution

    await engine.stop()

    assert engine.active_executions == {}
    engine._release_task_execution_lease.assert_awaited_once_with("task-1")


@pytest.mark.unit
def test_execution_polling_only_advances_after_driver_completion():
    engine = _engine_without_services()
    execution = ExecutionContext(
        task_id="task-1",
        agent_id="agent-1",
        task_data={},
        agent_data={},
        sandbox=None,
        git_manager=None,
        claude_wrapper=None,
        current_iteration=1,
        iterations=[],
        status=TaskStatus.EXECUTING,
        started_at=datetime.now(),
        completed_at=None,
        result=None,
        error=None,
    )
    execution.iterations.append(
        TaskIteration(
            iteration_number=1,
            step=ExecutionStep.EXECUTE_ITERATION,
            started_at=execution.started_at,
            completed_at=execution.started_at,
            input_data={},
            output_data={"development_complete": False},
            success=True,
            error_message=None,
        )
    )

    assert engine._determine_next_step(execution) == ExecutionStep.EXECUTE_ITERATION
    assert engine._is_task_complete(execution) is False

    execution.iterations[-1].output_data["development_complete"] = True
    assert engine._determine_next_step(execution) == ExecutionStep.REVIEW_CHANGES
    assert engine._is_task_complete(execution) is True


@pytest.mark.unit
@pytest.mark.asyncio
async def test_task_status_errors_are_persisted_as_terminal_results():
    mock_conn = AsyncMock()
    mock_conn.fetchval.return_value = "task-1"

    @asynccontextmanager
    async def fake_connection():
        yield mock_conn

    with patch("services.orchestrator.database.get_db_connection", fake_connection):
        await DatabaseManager.update_task_status(
            "task-1", "failed", {"error": "driver unavailable"}
        )

    mock_conn.fetchval.assert_awaited_once()
    query, status, result, updated_by, preserve_progress_result, task_id, epoch = (
        mock_conn.fetchval.await_args.args
    )
    assert "completed_at = CURRENT_TIMESTAMP" in query
    assert updated_by is None
    assert preserve_progress_result is False
    assert "RETURNING id" in query
    assert epoch is None
    assert (status, result, task_id) == (
        "failed",
        {"error": "driver unavailable"},
        "task-1",
    )


@pytest.mark.unit
@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("session_state", "development_complete"),
    [("running", False), ("completed", True)],
)
async def test_sdk_poll_result_controls_development_completion(
    session_state, development_complete
):
    engine = _engine_without_services()
    execution = ExecutionContext(
        task_id="task-1",
        agent_id="agent-1",
        task_data={"title": "Task", "description": "Description"},
        agent_data={},
        sandbox=SimpleNamespace(workspace_path="/workspace"),
        git_manager=None,
        claude_wrapper=None,
        current_iteration=0,
        iterations=[],
        status=TaskStatus.EXECUTING,
        started_at=datetime.now(),
        completed_at=None,
        result=None,
        error=None,
    )
    execution.claude_sdk_manager = AsyncMock()
    execution.claude_sdk_manager.register_interaction_callback = MagicMock()
    execution.claude_sdk_manager.start_session.return_value = "session-1"
    execution.claude_sdk_manager.get_session_status.return_value = {
        "state": session_state,
        "workspace_path": "/workspace",
        "current_interaction": None,
    }
    iteration = TaskIteration(
        iteration_number=1,
        step=ExecutionStep.EXECUTE_ITERATION,
        started_at=datetime.now(),
        completed_at=None,
        input_data={},
        output_data=None,
        success=False,
        error_message=None,
    )

    await engine._step_execute_iteration(execution, iteration)

    assert iteration.output_data["development_complete"] is development_complete
    assert iteration.output_data["iteration_completed"] is development_complete


@pytest.mark.unit
@pytest.mark.asyncio
async def test_missing_execution_driver_fails_instead_of_claiming_completion():
    engine = _engine_without_services()
    execution = ExecutionContext(
        task_id="task-1",
        agent_id="agent-1",
        task_data={},
        agent_data={},
        sandbox=None,
        git_manager=None,
        claude_wrapper=None,
        current_iteration=0,
        iterations=[],
        status=TaskStatus.EXECUTING,
        started_at=datetime.now(),
        completed_at=None,
        result=None,
        error=None,
    )
    iteration = TaskIteration(
        iteration_number=1,
        step=ExecutionStep.EXECUTE_ITERATION,
        started_at=datetime.now(),
        completed_at=None,
        input_data={},
        output_data=None,
        success=False,
        error_message=None,
    )

    with pytest.raises(RuntimeError, match="execution driver is unavailable"):
        await engine._step_execute_iteration(execution, iteration)

    assert iteration.output_data == {
        "error": "Task execution driver is unavailable; no Claude SDK session can be started",
        "development_complete": False,
    }


@pytest.mark.unit
@pytest.mark.asyncio
@pytest.mark.parametrize("pr_result", [None, "raises"])
async def test_failed_or_unconfirmed_pull_request_does_not_complete_task(pr_result):
    engine = _engine_without_services()
    engine._store_task_iteration = AsyncMock()
    engine._cleanup_execution = AsyncMock()
    create_pull_request = AsyncMock(
        side_effect=(
            RuntimeError("PR creation failed") if pr_result == "raises" else None
        )
    )
    if pr_result is None:
        create_pull_request.return_value = None

    execution = ExecutionContext(
        task_id="task-1",
        agent_id="agent-1",
        task_data={"title": "Task", "description": "Description"},
        agent_data={},
        sandbox=None,
        git_manager=SimpleNamespace(
            feature_branch="feature/task-1", create_pull_request=create_pull_request
        ),
        claude_wrapper=None,
        current_iteration=2,
        iterations=[
            TaskIteration(
                iteration_number=1,
                step=ExecutionStep.EXECUTE_ITERATION,
                started_at=datetime.now(),
                completed_at=datetime.now(),
                input_data={},
                output_data={"development_complete": True},
                success=True,
                error_message=None,
            ),
            TaskIteration(
                iteration_number=2,
                step=ExecutionStep.COMMIT_CHANGES,
                started_at=datetime.now(),
                completed_at=datetime.now(),
                input_data={},
                output_data={"commit_hash": "commit-1"},
                success=True,
                error_message=None,
            ),
        ],
        status=TaskStatus.COMMITTING,
        started_at=datetime.now(),
        completed_at=None,
        result=None,
        error=None,
    )
    engine.active_executions = {"task-1": execution}

    await engine._process_task_execution("task-1")
    await asyncio.sleep(0)

    assert execution.status == TaskStatus.FAILED
    assert execution.completed_at is not None
    assert "Pull request" in execution.error or "PR creation failed" in execution.error
    engine._update_task_status.assert_awaited_once()
    assert engine._update_task_status.await_args.args[1] == TaskStatus.FAILED
    engine._cleanup_execution.assert_awaited_once_with("task-1")


@pytest.mark.unit
@pytest.mark.asyncio
async def test_cancel_waits_for_finalization_before_changing_terminal_status():
    engine = _engine_without_services()
    engine._store_task_iteration = AsyncMock()
    engine._store_completion_metrics = AsyncMock()
    engine._cleanup_execution = AsyncMock()
    engine.knowledge_extractor = None
    pr_creation_started = asyncio.Event()
    allow_pr_creation_to_finish = asyncio.Event()

    async def create_pull_request(**_kwargs):
        pr_creation_started.set()
        await allow_pr_creation_to_finish.wait()
        return SimpleNamespace(url="https://example.test/pull/1")

    execution = ExecutionContext(
        task_id="task-1",
        agent_id="agent-1",
        task_data={"title": "Task", "description": "Description"},
        agent_data={},
        sandbox=None,
        git_manager=SimpleNamespace(
            feature_branch="feature/task-1", create_pull_request=create_pull_request
        ),
        claude_wrapper=None,
        current_iteration=2,
        iterations=[
            TaskIteration(
                iteration_number=1,
                step=ExecutionStep.EXECUTE_ITERATION,
                started_at=datetime.now(),
                completed_at=datetime.now(),
                input_data={},
                output_data={"development_complete": True},
                success=True,
                error_message=None,
            ),
            TaskIteration(
                iteration_number=2,
                step=ExecutionStep.COMMIT_CHANGES,
                started_at=datetime.now(),
                completed_at=datetime.now(),
                input_data={},
                output_data={"commit_hash": "commit-1"},
                success=True,
                error_message=None,
            ),
        ],
        status=TaskStatus.COMMITTING,
        started_at=datetime.now(),
        completed_at=None,
        result=None,
        error=None,
    )
    engine.active_executions = {"task-1": execution}

    processing = asyncio.create_task(engine._process_task_execution("task-1"))
    await pr_creation_started.wait()
    cancelling = asyncio.create_task(engine.cancel_task_execution("task-1"))
    await asyncio.sleep(0)

    assert cancelling.done() is False
    allow_pr_creation_to_finish.set()
    await processing

    assert await cancelling is False
    assert execution.status == TaskStatus.COMPLETED
    assert [call.args[1] for call in engine._update_task_status.await_args_list] == [
        TaskStatus.COMPLETED
    ]


@pytest.mark.unit
@pytest.mark.asyncio
async def test_cancel_waits_for_step_failure_and_does_not_overwrite_failed_status():
    engine = _engine_without_services()
    engine._cleanup_execution = AsyncMock()
    step_started = asyncio.Event()
    allow_step_failure = asyncio.Event()

    async def fail_step(_execution, _step):
        step_started.set()
        await allow_step_failure.wait()
        raise RuntimeError("driver failed")

    engine._determine_next_step = MagicMock(return_value=ExecutionStep.ANALYZE_TASK)
    engine._execute_step = AsyncMock(side_effect=fail_step)
    execution = ExecutionContext(
        task_id="task-1",
        agent_id="agent-1",
        task_data={},
        agent_data={},
        sandbox=None,
        git_manager=None,
        claude_wrapper=None,
        current_iteration=0,
        iterations=[],
        status=TaskStatus.PENDING,
        started_at=datetime.now(),
        completed_at=None,
        result=None,
        error=None,
    )
    engine.active_executions["task-1"] = execution

    processing = asyncio.create_task(engine._process_task_execution("task-1"))
    await step_started.wait()
    cancelling = asyncio.create_task(engine.cancel_task_execution("task-1"))
    await asyncio.sleep(0)

    assert cancelling.done() is False
    allow_step_failure.set()
    await processing

    assert await cancelling is False
    assert execution.status == TaskStatus.FAILED
    assert execution.error == "driver failed"
    assert [call.args[1] for call in engine._update_task_status.await_args_list] == [
        TaskStatus.FAILED
    ]
    await asyncio.sleep(0)


@pytest.mark.unit
@pytest.mark.asyncio
@pytest.mark.parametrize("terminal_status", ["completed", "failed", "cancelled"])
async def test_every_terminal_task_status_writes_completion_timestamp(terminal_status):
    mock_conn = AsyncMock()
    mock_conn.fetchval.return_value = "task-1"

    @asynccontextmanager
    async def fake_connection():
        yield mock_conn

    with patch("services.orchestrator.database.get_db_connection", fake_connection):
        await DatabaseManager.update_task_status(
            "task-1", terminal_status, {"status": terminal_status}
        )

    query = mock_conn.fetchval.await_args.args[0]
    assert "completed_at = CURRENT_TIMESTAMP" in query


@pytest.mark.unit
@pytest.mark.asyncio
async def test_restarting_task_clears_previous_terminal_result_and_timestamp():
    mock_conn = AsyncMock()
    mock_conn.fetchval.return_value = "task-1"

    @asynccontextmanager
    async def fake_connection():
        yield mock_conn

    with patch("services.orchestrator.database.get_db_connection", fake_connection):
        await DatabaseManager.update_task_status("task-1", "pending")

    query, status, result, updated_by, preserve_progress_result, task_id, epoch = (
        mock_conn.fetchval.await_args.args
    )
    assert "ELSE NULL END" in query
    assert "completed_at = NULL" in query
    assert epoch is None
    assert (status, result, updated_by, preserve_progress_result, task_id) == (
        "pending",
        None,
        None,
        False,
        "task-1",
    )


@pytest.mark.unit
@pytest.mark.asyncio
async def test_task_start_claim_is_atomic_and_allows_only_new_or_recoverable_rows():
    mock_conn = AsyncMock()
    mock_conn.fetchval.return_value = 8

    @asynccontextmanager
    async def fake_connection():
        yield mock_conn

    with patch("services.orchestrator.database.get_db_connection", fake_connection):
        claimed = await DatabaseManager.claim_task_execution_start("task-1")

    query, task_id, marker = mock_conn.fetchval.await_args.args
    assert claimed == 8
    assert "status IN ('pending', 'assigned')" in query
    assert "execution_requested" in query
    assert "status = 'failed'" in query
    assert "recoverable" in query
    assert "execution_epoch" in query
    assert "RETURNING (execution_context->>'execution_epoch')::bigint" in query
    assert (task_id, marker) == ("task-1", {"execution_requested": True})


@pytest.mark.unit
@pytest.mark.asyncio
async def test_stale_recovery_compare_and_set_does_not_clobber_newer_task_state():
    mock_conn = AsyncMock()
    mock_conn.fetchval.return_value = None

    @asynccontextmanager
    async def fake_connection():
        yield mock_conn

    with patch("services.orchestrator.database.get_db_connection", fake_connection):
        marked = await DatabaseManager.mark_task_execution_interrupted("task-1")

    query, task_id, result, expected_epoch = mock_conn.fetchval.await_args.args
    assert marked is False
    assert "status IN" in query
    assert "execution_requested" in query
    assert "RETURNING id" in query
    assert task_id == "task-1"
    assert result["recoverable"] is True
    assert expected_epoch is None


@pytest.mark.unit
@pytest.mark.asyncio
async def test_retry_iteration_persistence_uses_next_task_wide_number_and_epoch():
    engine = _engine_without_services()
    execution = ExecutionContext(
        task_id="task-1",
        agent_id="agent-1",
        task_data={},
        agent_data={},
        sandbox=None,
        git_manager=None,
        claude_wrapper=None,
        current_iteration=0,
        iterations=[],
        status=TaskStatus.EXECUTING,
        started_at=datetime.now(),
        completed_at=None,
        result=None,
        error=None,
        execution_epoch=8,
    )
    engine.active_executions["task-1"] = execution
    iteration = TaskIteration(
        iteration_number=1,
        step=ExecutionStep.ANALYZE_TASK,
        started_at=datetime.now(),
        completed_at=datetime.now(),
        input_data={},
        output_data={"retry": True},
        success=True,
        error_message=None,
    )
    mock_conn = AsyncMock()
    mock_conn.fetchval.return_value = 6

    @asynccontextmanager
    async def fake_connection():
        yield mock_conn

    with patch(
        "services.orchestrator.task_execution_engine.get_db_connection",
        fake_connection,
    ):
        await engine._store_task_iteration("task-1", iteration)

    query, iteration_id, task_id, step, *_values, execution_epoch = (
        mock_conn.fetchval.await_args.args
    )
    assert "MAX(iteration_number)" in query
    assert "current_owner" in query
    assert "RETURNING iteration_number" in query
    assert (task_id, step, execution_epoch) == (
        "task-1",
        ExecutionStep.ANALYZE_TASK.value,
        8,
    )
    assert iteration_id
    assert iteration.iteration_number == 6


@pytest.mark.unit
@pytest.mark.asyncio
async def test_stale_execution_epoch_cannot_write_task_status_or_iteration():
    mock_conn = AsyncMock()
    mock_conn.fetchval.return_value = None

    @asynccontextmanager
    async def fake_connection():
        yield mock_conn

    with patch("services.orchestrator.database.get_db_connection", fake_connection):
        updated = await DatabaseManager.update_task_status(
            "task-1", "completed", {"ok": True}, execution_epoch=7
        )

    query, *_values, task_id, expected_epoch = mock_conn.fetchval.await_args.args
    assert updated is False
    assert "execution_context->>'execution_epoch'" in query
    assert "RETURNING id" in query
    assert (task_id, expected_epoch) == ("task-1", 7)


@pytest.mark.unit
@pytest.mark.asyncio
async def test_stale_execution_epoch_cannot_persist_an_iteration():
    engine = _engine_without_services()
    engine.active_executions["task-1"] = ExecutionContext(
        task_id="task-1",
        agent_id="agent-1",
        task_data={},
        agent_data={},
        sandbox=None,
        git_manager=None,
        claude_wrapper=None,
        current_iteration=0,
        iterations=[],
        status=TaskStatus.EXECUTING,
        started_at=datetime.now(),
        completed_at=None,
        result=None,
        error=None,
        execution_epoch=7,
    )
    mock_conn = AsyncMock()
    mock_conn.fetchval.return_value = None

    @asynccontextmanager
    async def fake_connection():
        yield mock_conn

    with patch(
        "services.orchestrator.task_execution_engine.get_db_connection",
        fake_connection,
    ):
        with pytest.raises(StaleExecutionEpochError):
            await engine._store_task_iteration(
                "task-1",
                TaskIteration(
                    iteration_number=1,
                    step=ExecutionStep.ANALYZE_TASK,
                    started_at=datetime.now(),
                    completed_at=datetime.now(),
                    input_data={},
                    output_data={},
                    success=True,
                    error_message=None,
                ),
            )


@pytest.mark.unit
@pytest.mark.asyncio
async def test_agent_progress_status_preserves_result_and_clears_terminal_timestamp():
    mock_conn = AsyncMock()
    mock_conn.fetchval.return_value = "task-1"

    @asynccontextmanager
    async def fake_connection():
        yield mock_conn

    with patch("services.orchestrator.database.get_db_connection", fake_connection):
        await DatabaseManager.update_task_status(
            "task-1",
            "executing",
            {"progress": 50},
            updated_by="agent-1",
            preserve_progress_result=True,
        )

    query, status, result, updated_by, preserve_progress_result, task_id, epoch = (
        mock_conn.fetchval.await_args.args
    )
    assert "CASE WHEN $4 THEN COALESCE($2, result) ELSE NULL END" in query
    assert "completed_at = NULL" in query
    assert epoch is None
    assert (status, result, updated_by, preserve_progress_result, task_id) == (
        "executing",
        {"progress": 50},
        "agent-1",
        True,
        "task-1",
    )
