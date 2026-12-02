"""Headless app runner — runs the real frontend in headless Chromium for the MCP tools.

Much of ProtectionPro only exists as browser JavaScript (Demand's ADMD request building,
BOQ, schedules, Auto layout, sync, drawing exports …). Rather than re-writing it in
Python, an MCP call opens the saved project in the app itself, calls the app's own
functions through ``Automation`` (frontend/js/automation.js), optionally saves, and
returns what they returned.

Each call gets a fresh browser context (no shared storage) signed in with a short-lived
page token for the caller (routes/automation.py mints it). Nothing the page does can
leave the app's own origin: requests and WebSockets elsewhere are aborted, everything
else is sent to a proxy that doesn't exist, and WebRTC can't send UDP.
The browser starts on first use and closes after ``IDLE_S`` seconds unused.

Needs ``pip install playwright && playwright install --with-deps chromium`` (the
backend image does this); without it ``available()`` is False and the route says so.
"""

import asyncio
import json
import os
import re
import time
from typing import Any, Optional
from urllib.parse import urlsplit

try:
    from playwright.async_api import async_playwright, Error as PlaywrightError
except ImportError:                     # optional dependency
    async_playwright = None

    class PlaywrightError(Exception):
        pass


IDLE_S = 300
NAV_TIMEOUT_MS = 90_000
MAX_ERRORS = 20


class AutomationError(Exception):
    """A failure to report to the caller (bad script, action error, save conflict …)."""


def available() -> bool:
    return async_playwright is not None and os.environ.get("PP_AUTOMATION", "1") != "0"


def self_url() -> str:
    """Where the browser loads the app: this backend, which serves the frontend at /."""
    return (os.environ.get("PP_SELF_URL")
            or f"http://127.0.0.1:{os.environ.get('PORT', '8000')}").rstrip("/")


_pw = None
_browser = None
_last_used = 0.0
_launch_lock = asyncio.Lock()
_slots = asyncio.Semaphore(int(os.environ.get("PP_AUTOMATION_PAGES", "2")))
_reaper: Optional[asyncio.Task] = None
_active = 0


async def _get_browser():
    global _pw, _browser, _reaper
    async with _launch_lock:
        if _browser is None or not _browser.is_connected():
            if _pw is None:
                _pw = await async_playwright().start()
            # Belt and braces with the per-request guard in run(): every connection that
            # isn't to the app itself (WebSockets included) goes to a proxy that doesn't
            # exist, and WebRTC may not send UDP outside a proxy.
            args = ["--disable-dev-shm-usage",
                    "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
                    "--webrtc-ip-handling-policy=disable_non_proxied_udp"]
            host = urlsplit(self_url()).netloc
            proxy = {"server": "http://127.0.0.1:9", "bypass": f"<-loopback>,{host}"}  # this order
            sandbox = os.environ.get("PP_AUTOMATION_SANDBOX", "1") != "0"
            try:
                _browser = await _pw.chromium.launch(headless=True, chromium_sandbox=sandbox,
                                                     args=args, proxy=proxy)
            except PlaywrightError as e:
                if sandbox and "sandbox" in str(e).lower():
                    raise AutomationError(
                        "Chromium's sandbox can't start in this container (Docker's default seccomp "
                        "profile blocks user namespaces). Run the backend with a seccomp profile that "
                        "allows them, or set PP_AUTOMATION_SANDBOX=0 to run the headless app "
                        "unsandboxed.")
                raise AutomationError("Could not start headless Chromium: " + str(e).split("\n")[0])
        if _reaper is None or _reaper.done():
            _reaper = asyncio.get_running_loop().create_task(_reap())
        return _browser


async def _reap():
    """Close the browser once it has sat unused for IDLE_S."""
    global _browser
    while True:
        await asyncio.sleep(30)
        if _active == 0 and time.monotonic() - _last_used > IDLE_S:
            async with _launch_lock:
                if _browser is not None:
                    try:
                        await _browser.close()
                    except PlaywrightError:
                        pass
                    _browser = None
            return


def _same_origin(url: str, origin: str) -> bool:
    if url.startswith(("data:", "blob:", "about:")):
        return True
    u, o = urlsplit(url), urlsplit(origin)
    return (u.scheme, u.netloc) == (o.scheme, o.netloc)


_INIT = """
(([token]) => {
  try {
    localStorage.setItem('protectionpro-token', token);
    localStorage.setItem('pp-open-last', '0');
    localStorage.removeItem('protectionpro-auto-save-backup');
  } catch (_) {}
  window.__PP_AUTOMATION = true;
})
"""


async def run(token: str, *, project_id: Optional[int], action: Optional[str] = None,
              args: Optional[dict] = None, script: Optional[str] = None,
              save: bool = False, label: str = "", timeout_s: float = 120) -> dict:
    """Open ``project_id`` in the app, run ``action`` (an Automation action) or ``script``
    (the body of an async JS function; ``args`` is in scope), save if asked, and return
    ``{"result", "saved", "errors"}``."""
    global _last_used, _active
    if not available():
        raise AutomationError("The headless app runner is not installed on this server "
                              "(playwright + chromium).")
    origin = self_url()
    errors: list[str] = []
    async with _slots:
        _active += 1
        _last_used = time.monotonic()
        try:
            browser = await _get_browser()
        except AutomationError:
            _active -= 1
            raise
        ctx = await browser.new_context(bypass_csp=True, accept_downloads=False,
                                        viewport={"width": 1600, "height": 1000})
        try:
            async def guard(route):
                if _same_origin(route.request.url, origin):
                    await route.continue_()
                else:
                    await route.abort("blockedbyclient")
            await ctx.route("**/*", guard)

            async def ws_guard(ws):
                if _same_origin(ws.url.replace("ws", "http", 1), origin):
                    ws.connect_to_server()
                else:
                    await ws.close(code=1008, reason="blocked")
            await ctx.route_web_socket(re.compile(".*"), ws_guard)
            await ctx.add_init_script(script=f"({_INIT})({_js([token])})")
            page = await ctx.new_page()
            page.on("pageerror", lambda e: len(errors) < MAX_ERRORS and errors.append(str(e)))
            page.set_default_timeout(timeout_s * 1000)
            await page.goto(origin + "/", wait_until="load", timeout=NAV_TIMEOUT_MS)
            await page.wait_for_function("() => typeof Automation !== 'undefined' && Automation.isReady()",
                                         timeout=NAV_TIMEOUT_MS)
            result = await asyncio.wait_for(
                _drive(page, project_id, action, args or {}, script, save, label), timeout_s)
            return {"result": result.get("result"), "saved": result.get("saved"),
                    "errors": errors}
        except asyncio.TimeoutError:
            raise AutomationError(f"Timed out after {timeout_s:.0f} s"
                                  + (f"; page errors: {errors}" if errors else ""))
        except PlaywrightError as e:
            msg = str(e).split("\n")[0]
            raise AutomationError(msg + (f"; page errors: {errors}" if errors else ""))
        finally:
            _active -= 1
            _last_used = time.monotonic()
            try:
                await ctx.close()
            except PlaywrightError:
                pass


def _js(v: Any) -> str:
    return json.dumps(v)


async def _drive(page, project_id, action, args, script, save, label) -> dict:
    if project_id is not None:
        await page.evaluate("(id) => Automation.open(id)", project_id)
    if script is not None:
        # The agent's code becomes the body of an async function (no in-page eval, so CSP
        # never matters); its return value must be JSON-serialisable.
        fn = "async (args) => {\n" + script + "\n}"
        result = await page.evaluate(f"(a) => Automation.wrap(({fn}), a)", args)
    elif action:
        result = await page.evaluate("([n, a]) => Automation.run(n, a)", [action, args])
    else:
        result = None
    if isinstance(result, dict) and result.get("__automationError"):
        raise AutomationError(result["__automationError"])
    saved = None
    if save:
        saved = await page.evaluate("(l) => Automation.save(l)", label or "Saved by an AI app")
        if isinstance(saved, dict) and saved.get("__automationError"):
            raise AutomationError(saved["__automationError"])
    return {"result": result, "saved": saved}
