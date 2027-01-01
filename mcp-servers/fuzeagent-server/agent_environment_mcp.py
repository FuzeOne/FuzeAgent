"""Run FuzeAgent's existing MCP tools plus isolated agent terminal tools."""

from __future__ import annotations

import argparse
import json
import os

import uvicorn
from mcp.server.sse import SseServerTransport
from mcp.types import (
    CallToolRequest,
    CallToolResult,
    ListToolsRequest,
    ServerResult,
    TextContent,
    Tool,
)
from server import FuzeAgentClient, FuzeAgentMCPServer
from starlette.applications import Starlette
from starlette.requests import Request
from starlette.responses import Response
from starlette.routing import Mount, Route

_TOOL = Tool(
    name="agent_environment_terminal",
    description=(
        "Open, list, run commands in, read output from, or close a terminal in "
        "an agent's isolated environment."
    ),
    inputSchema={
        "type": "object",
        "properties": {
            "organization_id": {"type": "string"},
            "agent_id": {"type": "string"},
            "operation": {
                "type": "string",
                "enum": ["open", "list", "run", "output", "close"],
            },
            "terminal_id": {"type": "string"},
            "command": {"type": "string", "maxLength": 8192},
            "lines": {"type": "integer", "minimum": 1, "maximum": 500},
        },
        "required": ["organization_id", "agent_id", "operation"],
    },
)


def create_app() -> Starlette:
    base_url = os.getenv("FUZEAGENT_API_URL", "http://localhost:8000")
    server = FuzeAgentMCPServer(base_url)
    protocol = server.server
    old_list_handler = protocol.request_handlers[ListToolsRequest]
    old_call_handler = protocol.request_handlers[CallToolRequest]

    @protocol.list_tools()
    async def list_tools(request: ListToolsRequest) -> list[Tool]:
        result = await old_list_handler(request)
        tools = list(result.root.tools)
        if all(tool.name != _TOOL.name for tool in tools):
            tools.append(_TOOL)
        return tools

    async def call_tool(request: CallToolRequest):
        if request.params.name != _TOOL.name:
            return await old_call_handler(request)

        arguments = request.params.arguments or {}
        environment_client = FuzeAgentClient(
            os.getenv("AGENT_ENVIRONMENT_API_URL", "http://orchestrator:8000")
        )
        try:
            result = await environment_client.post(
                "/api/studio/mcp/call-tool",
                {"tool_name": _TOOL.name, "arguments": arguments},
            )
            return ServerResult(
                CallToolResult(
                    content=[TextContent(type="text", text=json.dumps(result))]
                )
            )
        except Exception as exc:
            return ServerResult(
                CallToolResult(
                    content=[TextContent(type="text", text=str(exc))], isError=True
                )
            )
        finally:
            await environment_client.close()

    protocol.request_handlers[CallToolRequest] = call_tool
    transport = SseServerTransport("/messages/")

    async def health(_: Request) -> Response:
        try:
            await server.api_client.get("/health")
            return Response(
                json.dumps({"status": "healthy", "api_connection": "ok"}),
                media_type="application/json",
            )
        except Exception:
            return Response(
                json.dumps({"status": "unhealthy", "api_connection": "failed"}),
                status_code=503,
                media_type="application/json",
            )

    async def sse(request: Request) -> Response:
        async with transport.connect_sse(
            request.scope, request.receive, request._send
        ) as (read_stream, write_stream):
            await protocol.run(
                read_stream,
                write_stream,
                protocol.create_initialization_options(),
            )
        return Response()

    return Starlette(
        routes=[
            Route("/health", health, methods=["GET"]),
            Route("/sse", sse, methods=["GET"]),
            Mount("/messages/", app=transport.handle_post_message),
        ]
    )


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--host", default="0.0.0.0")
    parser.add_argument("--port", type=int, default=8001)
    args = parser.parse_args()
    uvicorn.run(create_app(), host=args.host, port=args.port)


if __name__ == "__main__":
    main()
