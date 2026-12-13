"""Windowless Windows system-tray launcher for CellTech / CellGemma Studio (Local)."""

from __future__ import annotations

import argparse
import ctypes
import ctypes.wintypes as wintypes
import json
import os
import socket
import subprocess
import sys
import threading
import time
import urllib.request
import webbrowser
from pathlib import Path

# Win32 constants
WM_DESTROY = 0x0002
WM_CLOSE = 0x0010
WM_QUERYENDSESSION = 0x0011
WM_ENDSESSION = 0x0016
WM_COMMAND = 0x0111
WM_USER = 0x0400
WM_TRAYICON = WM_USER + 20
WM_LBUTTONDBLCLK = 0x0203
WM_RBUTTONUP = 0x0205
WM_CONTEXTMENU = 0x007B

NIM_ADD = 0x00000000
NIM_MODIFY = 0x00000001
NIM_DELETE = 0x00000002
NIF_MESSAGE = 0x00000001
NIF_ICON = 0x00000002
NIF_TIP = 0x00000004
NIF_INFO = 0x00000010
NIIF_INFO = 0x00000001

IMAGE_ICON = 1
LR_LOADFROMFILE = 0x00000010
LR_DEFAULTSIZE = 0x00000040

MF_STRING = 0x00000000
MF_GRAYED = 0x00000001
MF_SEPARATOR = 0x00000800
TPM_RIGHTALIGN = 0x0008
TPM_BOTTOMALIGN = 0x0020
TPM_RETURNCMD = 0x0100
TPM_NONOTIFY = 0x0080

MB_OK = 0x00000000
MB_ICONERROR = 0x00000010

CF_UNICODETEXT = 13
GMEM_MOVEABLE = 0x0002

CREATE_NO_WINDOW = 0x08000000

IDM_OPEN = 1001
IDM_COPY_LOCAL = 1002
IDM_COPY_LAN = 1003
IDM_OPEN_RUNS = 1004
IDM_OPEN_LOG = 1005
IDM_RESTART = 1006
IDM_QUIT = 1007

# Win32 types (64-bit safe)
LRESULT = ctypes.c_ssize_t
WNDPROC = ctypes.WINFUNCTYPE(LRESULT, wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM)

user32 = ctypes.windll.user32
kernel32 = ctypes.windll.kernel32
shell32 = ctypes.windll.shell32

# Explicit prototypes so 64-bit handles/pointers never truncate
user32.DefWindowProcW.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]
user32.DefWindowProcW.restype = LRESULT
user32.RegisterClassExW.argtypes = [ctypes.c_void_p]
user32.RegisterClassExW.restype = wintypes.ATOM
user32.CreateWindowExW.argtypes = [
    wintypes.DWORD, wintypes.LPCWSTR, wintypes.LPCWSTR, wintypes.DWORD,
    ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int,
    wintypes.HWND, wintypes.HMENU, wintypes.HINSTANCE, wintypes.LPVOID,
]
user32.CreateWindowExW.restype = wintypes.HWND
user32.DestroyWindow.argtypes = [wintypes.HWND]
user32.DestroyWindow.restype = wintypes.BOOL
user32.PostMessageW.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]
user32.PostMessageW.restype = wintypes.BOOL
user32.PostQuitMessage.argtypes = [ctypes.c_int]
user32.PostQuitMessage.restype = None
user32.GetMessageW.argtypes = [ctypes.c_void_p, wintypes.HWND, wintypes.UINT, wintypes.UINT]
user32.GetMessageW.restype = wintypes.BOOL
user32.TranslateMessage.argtypes = [ctypes.c_void_p]
user32.DispatchMessageW.argtypes = [ctypes.c_void_p]
user32.LoadImageW.argtypes = [wintypes.HINSTANCE, wintypes.LPCWSTR, wintypes.UINT, ctypes.c_int, ctypes.c_int, wintypes.UINT]
user32.LoadImageW.restype = wintypes.HANDLE
user32.LoadIconW.argtypes = [wintypes.HINSTANCE, wintypes.LPCWSTR]
user32.LoadIconW.restype = wintypes.HICON
user32.DestroyIcon.argtypes = [wintypes.HICON]
user32.CreatePopupMenu.argtypes = []
user32.CreatePopupMenu.restype = wintypes.HMENU
user32.AppendMenuW.argtypes = [wintypes.HMENU, wintypes.UINT, ctypes.c_size_t, wintypes.LPCWSTR]
user32.SetMenuDefaultItem.argtypes = [wintypes.HMENU, wintypes.UINT, wintypes.UINT]
user32.TrackPopupMenu.argtypes = [
    wintypes.HMENU, wintypes.UINT, ctypes.c_int, ctypes.c_int,
    ctypes.c_int, wintypes.HWND, ctypes.c_void_p,
]
user32.TrackPopupMenu.restype = wintypes.BOOL
user32.DestroyMenu.argtypes = [wintypes.HMENU]
user32.SetForegroundWindow.argtypes = [wintypes.HWND]
user32.GetCursorPos.argtypes = [ctypes.POINTER(wintypes.POINT)]
user32.MessageBoxW.argtypes = [wintypes.HWND, wintypes.LPCWSTR, wintypes.LPCWSTR, wintypes.UINT]
user32.OpenClipboard.argtypes = [wintypes.HWND]
user32.EmptyClipboard.argtypes = []
user32.SetClipboardData.argtypes = [wintypes.UINT, wintypes.HANDLE]
user32.CloseClipboard.argtypes = []

kernel32.GetModuleHandleW.argtypes = [wintypes.LPCWSTR]
kernel32.GetModuleHandleW.restype = wintypes.HMODULE
kernel32.GlobalAlloc.argtypes = [wintypes.UINT, ctypes.c_size_t]
kernel32.GlobalAlloc.restype = wintypes.HGLOBAL
kernel32.GlobalLock.argtypes = [wintypes.HGLOBAL]
kernel32.GlobalLock.restype = ctypes.c_void_p
kernel32.GlobalUnlock.argtypes = [wintypes.HGLOBAL]
kernel32.CreateMutexW.argtypes = [ctypes.c_void_p, wintypes.BOOL, wintypes.LPCWSTR]
kernel32.CreateMutexW.restype = wintypes.HANDLE
kernel32.GetLastError.argtypes = []
kernel32.GetLastError.restype = wintypes.DWORD
kernel32.CloseHandle.argtypes = [wintypes.HANDLE]

shell32.Shell_NotifyIconW.argtypes = [wintypes.DWORD, ctypes.c_void_p]
shell32.Shell_NotifyIconW.restype = wintypes.BOOL


class WNDCLASSEXW(ctypes.Structure):
    _fields_ = [
        ("cbSize", wintypes.UINT),
        ("style", wintypes.UINT),
        ("lpfnWndProc", WNDPROC),
        ("cbClsExtra", ctypes.c_int),
        ("cbWndExtra", ctypes.c_int),
        ("hInstance", wintypes.HINSTANCE),
        ("hIcon", wintypes.HICON),
        ("hCursor", wintypes.HANDLE),
        ("hbrBackground", wintypes.HBRUSH),
        ("lpszMenuName", wintypes.LPCWSTR),
        ("lpszClassName", wintypes.LPCWSTR),
        ("hIconSm", wintypes.HICON),
    ]


class GUID(ctypes.Structure):
    _fields_ = [
        ("Data1", wintypes.DWORD),
        ("Data2", wintypes.WORD),
        ("Data3", wintypes.WORD),
        ("Data4", ctypes.c_ubyte * 8),
    ]


class NOTIFYICONDATAW(ctypes.Structure):
    _fields_ = [
        ("cbSize", wintypes.DWORD),
        ("hWnd", wintypes.HWND),
        ("uID", wintypes.UINT),
        ("uFlags", wintypes.UINT),
        ("uCallbackMessage", wintypes.UINT),
        ("hIcon", wintypes.HICON),
        ("szTip", wintypes.WCHAR * 128),
        ("dwState", wintypes.DWORD),
        ("dwStateMask", wintypes.DWORD),
        ("szInfo", wintypes.WCHAR * 256),
        ("uVersion", wintypes.UINT),
        ("szInfoTitle", wintypes.WCHAR * 64),
        ("dwInfoFlags", wintypes.DWORD),
        ("guidItem", GUID),
        ("hBalloonIcon", wintypes.HICON),
    ]


def get_app_dir() -> Path:
    if getattr(sys, "frozen", False):
        return Path(sys.executable).resolve().parent
    return Path(__file__).resolve().parent.parent


def load_config(app_dir: Path) -> dict:
    cfg = {"host": "0.0.0.0", "port": 8765}
    cfg_path = app_dir / "config.json"
    if cfg_path.exists():
        try:
            raw = json.loads(cfg_path.read_text(encoding="utf-8"))
            if isinstance(raw, dict):
                if raw.get("host") in ("0.0.0.0", "127.0.0.1"):
                    cfg["host"] = raw["host"]
                port = int(raw.get("port", 8765))
                if 1024 <= port <= 65535:
                    cfg["port"] = port
        except Exception:
            pass
    return cfg


def is_server_healthy(port: int, timeout: float = 1.2) -> bool:
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/health", timeout=timeout) as resp:
            return resp.status == 200
    except Exception:
        return False


def detect_lan_ip() -> str | None:
    try:
        sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        sock.connect(("8.8.8.8", 80))
        ip = sock.getsockname()[0]
        sock.close()
        if ip and not ip.startswith("127.") and not ip.startswith("169.254."):
            return ip
    except Exception:
        pass
    return None


def copy_to_clipboard(text: str) -> None:
    encoded = (text + "\x00").encode("utf-16-le")
    hmem = kernel32.GlobalAlloc(GMEM_MOVEABLE, len(encoded))
    if not hmem:
        return
    ptr = kernel32.GlobalLock(hmem)
    if ptr:
        ctypes.memmove(ptr, encoded, len(encoded))
        kernel32.GlobalUnlock(hmem)
    if user32.OpenClipboard(None):
        try:
            user32.EmptyClipboard()
            user32.SetClipboardData(CF_UNICODETEXT, hmem)
        finally:
            user32.CloseClipboard()


def show_error_box(title: str, message: str) -> None:
    user32.MessageBoxW(None, message, title, MB_OK | MB_ICONERROR)


class CellTechTrayApp:
    def __init__(self, app_dir: Path, host: str, port: int, background: bool) -> None:
        self.app_dir = app_dir
        self.host = host
        self.port = port
        self.background = background
        self.local_url = f"http://127.0.0.1:{port}"
        self.log_dir = app_dir / "logs"
        self.log_path = self.log_dir / "celltech-server.log"
        self.pid_path = app_dir / "celltech.pid"
        self.server_proc: subprocess.Popen | None = None
        self.log_fp = None
        self.hwnd: int = 0
        self.hicon: int = 0
        self.shutting_down = False
        self._lock = threading.Lock()
        self._wndproc_ref = WNDPROC(self._wnd_proc)

    def _find_python(self) -> Path:
        venv_py = self.app_dir / ".venv" / "Scripts" / "python.exe"
        if venv_py.exists():
            return venv_py
        raise FileNotFoundError(
            f"CellTech Python environment not found at:\n{venv_py}\n\n"
            "Please re-run CellTech-Setup.exe to repair the installation."
        )

    def start_server(self) -> None:
        with self._lock:
            self.stop_server_locked()
            py_exe = self._find_python()
            self.log_dir.mkdir(parents=True, exist_ok=True)
            self.log_fp = self.log_path.open("a", encoding="utf-8", errors="replace")
            self.log_fp.write(f"\n=== CellTech Studio start ({time.strftime('%Y-%m-%d %H:%M:%S')}) ===\n")
            self.log_fp.flush()

            env = os.environ.copy()
            env["PYTHONUTF8"] = "1"
            self.server_proc = subprocess.Popen(
                [
                    str(py_exe),
                    "-m",
                    "uvicorn",
                    "backend.main:app",
                    "--host",
                    self.host,
                    "--port",
                    str(self.port),
                ],
                cwd=str(self.app_dir),
                stdout=self.log_fp,
                stderr=subprocess.STDOUT,
                stdin=subprocess.DEVNULL,
                creationflags=CREATE_NO_WINDOW,
                env=env,
            )
            try:
                self.pid_path.write_text(str(self.server_proc.pid), encoding="utf-8")
            except Exception:
                pass

    def stop_server_locked(self) -> None:
        proc = self.server_proc
        self.server_proc = None
        if proc is not None and proc.poll() is None:
            try:
                proc.terminate()
                proc.wait(timeout=4)
            except Exception:
                try:
                    proc.kill()
                except Exception:
                    pass
        if self.log_fp is not None:
            try:
                self.log_fp.close()
            except Exception:
                pass
            self.log_fp = None
        try:
            if self.pid_path.exists():
                self.pid_path.unlink()
        except Exception:
            pass

    def stop_server(self) -> None:
        with self._lock:
            self.stop_server_locked()

    def _notify_balloon(self, title: str, msg: str) -> None:
        if not self.hwnd:
            return
        nid = NOTIFYICONDATAW()
        nid.cbSize = ctypes.sizeof(NOTIFYICONDATAW)
        nid.hWnd = self.hwnd
        nid.uID = 1
        nid.uFlags = NIF_INFO
        nid.szInfoTitle = title[:63]
        nid.szInfo = msg[:255]
        nid.dwInfoFlags = NIIF_INFO
        shell32.Shell_NotifyIconW(NIM_MODIFY, ctypes.byref(nid))

    def _boot_worker(self, open_browser: bool) -> None:
        try:
            self.start_server()
        except Exception as exc:
            show_error_box("CellTech Studio", str(exc))
            if self.hwnd:
                user32.PostMessageW(self.hwnd, WM_CLOSE, 0, 0)
            return

        deadline = time.monotonic() + 20.0
        while time.monotonic() < deadline and not self.shutting_down:
            if self.server_proc and self.server_proc.poll() is not None:
                show_error_box(
                    "CellTech Studio Failed to Start",
                    f"The local backend exited unexpectedly (code {self.server_proc.returncode}).\n\n"
                    f"Check log:\n{self.log_path}",
                )
                if self.hwnd:
                    user32.PostMessageW(self.hwnd, WM_CLOSE, 0, 0)
                return
            if is_server_healthy(self.port, timeout=1.0):
                if open_browser:
                    webbrowser.open(self.local_url)
                lan_ip = detect_lan_ip() if self.host == "0.0.0.0" else None
                msg = f"Local: {self.local_url}"
                if lan_ip:
                    msg += f"\nLAN: http://{lan_ip}:{self.port}"
                self._notify_balloon("CellTech Studio Ready", msg)
                return
            time.sleep(0.25)

        if not self.shutting_down:
            show_error_box(
                "CellTech Studio Timeout",
                f"Backend did not respond on {self.local_url} within 20 seconds.\n\nCheck log:\n{self.log_path}",
            )

    def _show_context_menu(self) -> None:
        hmenu = user32.CreatePopupMenu()
        if not hmenu:
            return
        try:
            lan_ip = detect_lan_ip() if self.host == "0.0.0.0" else None
            user32.AppendMenuW(hmenu, MF_STRING, IDM_OPEN, "Open CellTech Studio")
            user32.SetMenuDefaultItem(hmenu, IDM_OPEN, 0)
            user32.AppendMenuW(hmenu, MF_STRING, IDM_COPY_LOCAL, f"Copy Local Link ({self.local_url})")
            if lan_ip:
                user32.AppendMenuW(hmenu, MF_STRING, IDM_COPY_LAN, f"Copy LAN Link (http://{lan_ip}:{self.port})")
            else:
                user32.AppendMenuW(hmenu, MF_STRING | MF_GRAYED, IDM_COPY_LAN, "LAN Access Disabled / Offline")
            user32.AppendMenuW(hmenu, MF_SEPARATOR, 0, None)
            user32.AppendMenuW(hmenu, MF_STRING, IDM_OPEN_RUNS, "Open Saved Runs Folder")
            user32.AppendMenuW(hmenu, MF_STRING, IDM_OPEN_LOG, "Open Server Log")
            user32.AppendMenuW(hmenu, MF_STRING, IDM_RESTART, "Restart Backend")
            user32.AppendMenuW(hmenu, MF_SEPARATOR, 0, None)
            user32.AppendMenuW(hmenu, MF_STRING, IDM_QUIT, "Quit CellTech")

            pt = wintypes.POINT()
            user32.GetCursorPos(ctypes.byref(pt))
            user32.SetForegroundWindow(self.hwnd)
            cmd = user32.TrackPopupMenu(
                hmenu,
                TPM_RIGHTALIGN | TPM_BOTTOMALIGN | TPM_RETURNCMD | TPM_NONOTIFY,
                pt.x,
                pt.y,
                0,
                self.hwnd,
                None,
            )
            if cmd:
                self._handle_menu_cmd(int(cmd), lan_ip)
        finally:
            user32.DestroyMenu(hmenu)

    def _handle_menu_cmd(self, cmd: int, lan_ip: str | None) -> None:
        if cmd == IDM_OPEN:
            webbrowser.open(self.local_url)
        elif cmd == IDM_COPY_LOCAL:
            copy_to_clipboard(self.local_url)
            self._notify_balloon("Link Copied", self.local_url)
        elif cmd == IDM_COPY_LAN and lan_ip:
            lan_url = f"http://{lan_ip}:{self.port}"
            copy_to_clipboard(lan_url)
            self._notify_balloon("LAN Link Copied", lan_url)
        elif cmd == IDM_OPEN_RUNS:
            runs_dir = self.app_dir / "data" / "runs"
            runs_dir.mkdir(parents=True, exist_ok=True)
            os.startfile(str(runs_dir))
        elif cmd == IDM_OPEN_LOG:
            if self.log_path.exists():
                os.startfile(str(self.log_path))
        elif cmd == IDM_RESTART:
            threading.Thread(target=self._boot_worker, args=(False,), daemon=True).start()
        elif cmd == IDM_QUIT:
            self.shutting_down = True
            user32.PostMessageW(self.hwnd, WM_CLOSE, 0, 0)

    def _wnd_proc(self, hwnd: int, msg: int, wparam: int, lparam: int) -> int:
        if msg == WM_TRAYICON:
            ev = lparam & 0xFFFF
            if ev == WM_LBUTTONDBLCLK:
                webbrowser.open(self.local_url)
                return 0
            if ev in (WM_RBUTTONUP, WM_CONTEXTMENU):
                self._show_context_menu()
                return 0
        elif msg in (WM_CLOSE, WM_ENDSESSION):
            self.shutting_down = True
            self.stop_server()
            self._remove_tray_icon()
            user32.DestroyWindow(hwnd)
            return 0
        elif msg == WM_QUERYENDSESSION:
            return 1
        elif msg == WM_DESTROY:
            user32.PostQuitMessage(0)
            return 0
        return user32.DefWindowProcW(hwnd, msg, wparam, lparam)

    def _load_tray_icon(self, hinst: int) -> int:
        ico_path = self.app_dir / "assets" / "icon.ico"
        if ico_path.exists():
            h = user32.LoadImageW(None, str(ico_path), IMAGE_ICON, 32, 32, LR_LOADFROMFILE)
            if h:
                return int(h)
        # Fallback to application icon or default Windows app icon
        h = user32.LoadIconW(hinst, ctypes.cast(1, wintypes.LPCWSTR))
        if not h:
            h = user32.LoadIconW(None, ctypes.cast(32512, wintypes.LPCWSTR))
        return int(h)

    def _add_tray_icon(self) -> None:
        nid = NOTIFYICONDATAW()
        nid.cbSize = ctypes.sizeof(NOTIFYICONDATAW)
        nid.hWnd = self.hwnd
        nid.uID = 1
        nid.uFlags = NIF_MESSAGE | NIF_ICON | NIF_TIP
        nid.uCallbackMessage = WM_TRAYICON
        nid.hIcon = self.hicon
        nid.szTip = f"CellTech Studio (Local) — :{self.port}"
        shell32.Shell_NotifyIconW(NIM_ADD, ctypes.byref(nid))

    def _remove_tray_icon(self) -> None:
        if self.hwnd:
            nid = NOTIFYICONDATAW()
            nid.cbSize = ctypes.sizeof(NOTIFYICONDATAW)
            nid.hWnd = self.hwnd
            nid.uID = 1
            shell32.Shell_NotifyIconW(NIM_DELETE, ctypes.byref(nid))
        if self.hicon:
            user32.DestroyIcon(self.hicon)
            self.hicon = 0

    def run(self) -> int:
        hinst = kernel32.GetModuleHandleW(None)
        class_name = f"CellTechStudioTrayWindow_{self.port}"

        wc = WNDCLASSEXW()
        wc.cbSize = ctypes.sizeof(WNDCLASSEXW)
        wc.lpfnWndProc = self._wndproc_ref
        wc.hInstance = hinst
        wc.lpszClassName = class_name
        user32.RegisterClassExW(ctypes.byref(wc))

        self.hwnd = user32.CreateWindowExW(
            0, class_name, "CellTech Studio", 0, 0, 0, 0, 0, None, None, hinst, None
        )
        if not self.hwnd:
            show_error_box("CellTech Studio", "Could not initialize Windows tray controller.")
            return 1

        self.hicon = self._load_tray_icon(hinst)
        self._add_tray_icon()

        threading.Thread(
            target=self._boot_worker,
            args=(not self.background,),
            daemon=True,
        ).start()

        msg = wintypes.MSG()
        while user32.GetMessageW(ctypes.byref(msg), None, 0, 0) > 0:
            user32.TranslateMessage(ctypes.byref(msg))
            user32.DispatchMessageW(ctypes.byref(msg))

        self.stop_server()
        return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="CellTech Studio Launcher")
    parser.add_argument("--background", action="store_true", help="Start silently in tray without opening browser")
    parser.add_argument("--host", choices=["0.0.0.0", "127.0.0.1"], default=None)
    parser.add_argument("--port", type=int, default=None)
    args = parser.parse_args()

    app_dir = get_app_dir()
    cfg = load_config(app_dir)
    host = args.host or cfg["host"]
    port = args.port or cfg["port"]

    # Fast path: if already running on this port, open browser (unless --background) and exit cleanly
    if is_server_healthy(port, timeout=0.8):
        if not args.background:
            webbrowser.open(f"http://127.0.0.1:{port}")
        return 0

    # Single-instance guard per port
    mutex = kernel32.CreateMutexW(None, False, f"Local\\CellTechStudioLauncher_{port}")
    if kernel32.GetLastError() == 183:  # ERROR_ALREADY_EXISTS
        if not args.background:
            webbrowser.open(f"http://127.0.0.1:{port}")
        if mutex:
            kernel32.CloseHandle(mutex)
        return 0

    try:
        tray = CellTechTrayApp(app_dir=app_dir, host=host, port=port, background=args.background)
        return tray.run()
    finally:
        if mutex:
            kernel32.CloseHandle(mutex)


if __name__ == "__main__":
    raise SystemExit(main())
