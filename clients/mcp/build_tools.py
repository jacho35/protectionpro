"""Regenerates protectionpro_mcp/tools.json — the tool list the local relay serves — from
the backend's MCP tools (backend/mcp_server.py). Run from the repo root after adding or
changing a tool:  python clients/mcp/build_tools.py   (needs the backend's requirements).
"""

import json
import os
import sys
from pathlib import Path

root = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(root))
os.environ.setdefault("SECRET_KEY", "build-tools")

from backend.mcp_server import tool_manifest  # noqa: E402

out = Path(__file__).parent / "protectionpro_mcp" / "tools.json"
out.write_text(json.dumps(tool_manifest(), indent=1) + "\n")
print(len(tool_manifest()), "tools")
