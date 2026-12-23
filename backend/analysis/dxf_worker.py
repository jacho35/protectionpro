"""Read an uploaded DXF in a process of its own.

A drawing can be slow or huge to expand (nested blocks, arrays), whatever its file size.
Parsing it inside the server blocked every other user, so the import route runs this
module as a child process with a time and a memory limit and stops it when it overruns.

    python -m backend.analysis.dxf_worker  < drawing.dxf  > result.json

Exit code 0: stdout is the JSON of parse_dxf(). Exit code 3: stdout is the reason.
"""

import asyncio
import json
import os
import sys
import tempfile
from pathlib import Path

TIME_LIMIT_S = float(os.environ.get("PP_DXF_TIME_S", "100"))   # under nginx's 120 s read timeout
MEMORY_LIMIT_MB = int(os.environ.get("PP_DXF_MEM_MB", "3072"))
_slots = asyncio.Semaphore(2)   # imports at once; the rest wait their turn


class DxfError(Exception):
    """The drawing could not be read; the message is for the user."""


class DxfTooHeavy(DxfError):
    """It ran past the time or memory limit."""


async def parse_in_worker(raw: bytes, what: str = "plan") -> bytes:
    """parse_dxf(raw), or read_terrain(raw) for what="terrain", as JSON bytes from a limited child process."""
    root = Path(__file__).resolve().parents[2]
    env = {k: v for k, v in os.environ.items() if k not in ("SECRET_KEY", "BOOTSTRAP_TOKEN")}
    env["PYTHONPATH"] = os.pathsep.join(filter(None, [str(root), env.get("PYTHONPATH")]))
    async with _slots:
        # Own temp folder: a stopped worker cannot clean up after itself.
        with tempfile.TemporaryDirectory(prefix="ppdxf-") as tmp:
            env["TMPDIR"] = tmp
            proc = await asyncio.create_subprocess_exec(
                sys.executable, "-m", "backend.analysis.dxf_worker", what, cwd=str(root), env=env,
                stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL)
            try:
                out, _ = await asyncio.wait_for(proc.communicate(raw), TIME_LIMIT_S)
            except asyncio.TimeoutError:
                raise DxfTooHeavy(f"it took longer than {TIME_LIMIT_S:.0f} s. "
                                  "Remove what the plan does not need (PURGE, explode arrays) and try again.")
            finally:
                if proc.returncode is None:
                    proc.kill()
                    await proc.wait()
    if proc.returncode == 0:
        return out
    if proc.returncode == 3:
        raise DxfError(out.decode("utf-8", "replace")[:500])
    raise DxfTooHeavy("it needs more memory than an import may use.")


def main() -> int:
    raw = sys.stdin.buffer.read()
    try:
        import resource
        limit = MEMORY_LIMIT_MB * 1024 * 1024
        resource.setrlimit(resource.RLIMIT_AS, (limit, limit))
    except (ImportError, ValueError, OSError):
        pass   # no such limit on this system
    if sys.argv[1:] == ["terrain"]:
        from .line_terrain import read_terrain as parse
    else:
        from .plan_dxf import parse_dxf as parse
    try:
        out = json.dumps(parse(raw), ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode("utf-8")
    except MemoryError:
        return 4
    except Exception as e:
        sys.stdout.buffer.write(str(e).encode("utf-8", "replace"))
        return 3
    sys.stdout.buffer.write(out)
    return 0


if __name__ == "__main__":
    sys.exit(main())
