"""CellTech Studio — Native Windows GUI Installer & Uninstaller."""

from __future__ import annotations

import argparse
import ctypes
import json
import os
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request
import winreg
import zipfile
from dataclasses import dataclass
from pathlib import Path

APP_NAME = "CellTech Studio"
APP_KEY = "CellTech"
APP_VERSION = "1.0.0"
APP_PUBLISHER = "CellTech (Local CellGemma Wrapper)"
DEFAULT_PORT = 8765
MODEL_NAME = "cellgemma-e4b"
HF_GGUF_REF = "hf.co/Sandeep4235/cellgemma-e4b-GGUF:Q6_K"
OLLAMA_SETUP_URL = "https://ollama.com/download/OllamaSetup.exe"
UV_WIN_ZIP_URL = "https://github.com/astral-sh/uv/releases/latest/download/uv-x86_64-pc-windows-msvc.zip"
UNINSTALL_REG_PATH = rf"Software\Microsoft\Windows\CurrentVersion\Uninstall\{APP_KEY}"
CREATE_NO_WINDOW = 0x08000000
WM_CLOSE = 0x0010

ANSI_RE = re.compile(r"\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07]*\x07")


def resource_base() -> Path:
    if getattr(sys, "frozen", False) and hasattr(sys, "_MEIPASS"):
        return Path(sys._MEIPASS)
    return Path(__file__).resolve().parent.parent


def default_install_dir() -> Path:
    local_app = os.environ.get("LOCALAPPDATA")
    if local_app:
        return Path(local_app) / APP_KEY
    return Path.home() / "AppData" / "Local" / APP_KEY


def start_menu_folder() -> Path:
    appdata = os.environ.get("APPDATA") or str(Path.home() / "AppData" / "Roaming")
    return Path(appdata) / "Microsoft" / "Windows" / "Start Menu" / "Programs" / APP_KEY


def startup_folder() -> Path:
    appdata = os.environ.get("APPDATA") or str(Path.home() / "AppData" / "Roaming")
    return Path(appdata) / "Microsoft" / "Windows" / "Start Menu" / "Programs" / "Startup"


def desktop_folder() -> Path:
    try:
        # Respect redirected Desktop / OneDrive Desktop via Shell Folders registry
        with winreg.OpenKey(
            winreg.HKEY_CURRENT_USER,
            r"Software\Microsoft\Windows\CurrentVersion\Explorer\User Shell Folders",
        ) as key:
            val, _ = winreg.QueryValueEx(key, "Desktop")
            expanded = os.path.expandvars(str(val))
            if expanded and Path(expanded).exists():
                return Path(expanded)
    except Exception:
        pass
    return Path.home() / "Desktop"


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


def find_ollama_exe() -> Path | None:
    found = shutil.which("ollama")
    if found:
        return Path(found)
    candidates = [
        Path(os.environ.get("LOCALAPPDATA", "")) / "Programs" / "Ollama" / "ollama.exe",
        Path(os.environ.get("ProgramFiles", r"C:\Program Files")) / "Ollama" / "ollama.exe",
    ]
    for p in candidates:
        if p.exists():
            return p
    return None


def find_uv_exe(install_dir: Path | None = None) -> Path | None:
    found = shutil.which("uv")
    if found:
        return Path(found)
    candidates = []
    if install_dir:
        candidates.append(install_dir / "bin" / "uv.exe")
    candidates.extend([
        Path.home() / ".local" / "bin" / "uv.exe",
        Path.home() / ".cargo" / "bin" / "uv.exe",
    ])
    for p in candidates:
        if p.exists():
            return p
    return None


def is_ollama_online(timeout: float = 1.5) -> bool:
    try:
        with urllib.request.urlopen("http://127.0.0.1:11434/api/tags", timeout=timeout) as resp:
            return resp.status == 200
    except Exception:
        return False


def has_cellgemma_model(ollama_exe: Path | None = None) -> bool:
    exe = ollama_exe or find_ollama_exe()
    if not exe:
        return False
    try:
        res = subprocess.run(
            [str(exe), "list"],
            capture_output=True,
            text=True,
            timeout=10,
            creationflags=CREATE_NO_WINDOW,
        )
        if res.returncode != 0:
            return False
        for line in res.stdout.splitlines():
            name = line.strip().split()[0].lower() if line.strip() else ""
            if name == MODEL_NAME or name.startswith(f"{MODEL_NAME}:"):
                return True
    except Exception:
        pass
    return False


def stop_running_celltech(install_dir: Path | None = None, port: int = DEFAULT_PORT) -> None:
    # 1. Politely close tray launcher window so uvicorn + tray icon exit cleanly
    try:
        user32 = ctypes.windll.user32
        user32.FindWindowW.argtypes = [ctypes.c_wchar_p, ctypes.c_wchar_p]
        user32.FindWindowW.restype = ctypes.c_void_p
        user32.PostMessageW.argtypes = [ctypes.c_void_p, ctypes.c_uint, ctypes.c_size_t, ctypes.c_ssize_t]
        hwnd = user32.FindWindowW(f"CellTechStudioTrayWindow_{port}", None)
        if hwnd:
            user32.PostMessageW(hwnd, WM_CLOSE, 0, 0)
            time.sleep(0.8)
    except Exception:
        pass

    # 2. Terminate tracked PID if still alive
    if install_dir:
        pid_file = install_dir / "celltech.pid"
        if pid_file.exists():
            try:
                pid = int(pid_file.read_text(encoding="utf-8").strip())
                subprocess.run(
                    ["taskkill", "/PID", str(pid), "/T", "/F"],
                    capture_output=True,
                    creationflags=CREATE_NO_WINDOW,
                )
            except Exception:
                pass
            try:
                pid_file.unlink()
            except Exception:
                pass


def create_shortcut(
    lnk_path: Path,
    target_path: Path,
    arguments: str = "",
    working_dir: Path | None = None,
    icon_path: Path | None = None,
    description: str = "",
) -> None:
    lnk_path.parent.mkdir(parents=True, exist_ok=True)
    ps_script = (
        "$ws = New-Object -ComObject WScript.Shell; "
        "$sc = $ws.CreateShortcut($env:CT_LNK); "
        "$sc.TargetPath = $env:CT_TGT; "
        "if ($env:CT_ARGS) { $sc.Arguments = $env:CT_ARGS }; "
        "if ($env:CT_CWD) { $sc.WorkingDirectory = $env:CT_CWD }; "
        "if ($env:CT_ICON) { $sc.IconLocation = $env:CT_ICON }; "
        "if ($env:CT_DESC) { $sc.Description = $env:CT_DESC }; "
        "$sc.Save()"
    )
    env = os.environ.copy()
    env["CT_LNK"] = str(lnk_path)
    env["CT_TGT"] = str(target_path)
    env["CT_ARGS"] = arguments
    env["CT_CWD"] = str(working_dir or target_path.parent)
    env["CT_ICON"] = f"{icon_path},0" if icon_path and icon_path.exists() else f"{target_path},0"
    env["CT_DESC"] = description
    res = subprocess.run(
        ["powershell.exe", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", ps_script],
        capture_output=True,
        text=True,
        env=env,
        creationflags=CREATE_NO_WINDOW,
    )
    if res.returncode != 0:
        raise RuntimeError(f"Failed to create shortcut {lnk_path.name}: {res.stderr.strip() or res.stdout.strip()}")


def write_uninstall_registry(install_dir: Path) -> None:
    uninstall_exe = install_dir / "Uninstall-CellTech.exe"
    icon_path = install_dir / "assets" / "icon.ico"
    total_kb = 0
    try:
        total_kb = sum(p.stat().st_size for p in install_dir.rglob("*") if p.is_file()) // 1024
    except Exception:
        total_kb = 250000

    with winreg.CreateKey(winreg.HKEY_CURRENT_USER, UNINSTALL_REG_PATH) as key:
        winreg.SetValueEx(key, "DisplayName", 0, winreg.REG_SZ, APP_NAME)
        winreg.SetValueEx(key, "DisplayVersion", 0, winreg.REG_SZ, APP_VERSION)
        winreg.SetValueEx(key, "Publisher", 0, winreg.REG_SZ, APP_PUBLISHER)
        winreg.SetValueEx(key, "InstallLocation", 0, winreg.REG_SZ, str(install_dir))
        winreg.SetValueEx(key, "DisplayIcon", 0, winreg.REG_SZ, str(icon_path))
        winreg.SetValueEx(key, "UninstallString", 0, winreg.REG_SZ, f'"{uninstall_exe}" --uninstall')
        winreg.SetValueEx(key, "QuietUninstallString", 0, winreg.REG_SZ, f'"{uninstall_exe}" --uninstall --silent')
        winreg.SetValueEx(key, "EstimatedSize", 0, winreg.REG_DWORD, max(1024, int(total_kb)))
        winreg.SetValueEx(key, "NoModify", 0, winreg.REG_DWORD, 1)
        winreg.SetValueEx(key, "NoRepair", 0, winreg.REG_DWORD, 1)


def remove_uninstall_registry() -> None:
    try:
        winreg.DeleteKey(winreg.HKEY_CURRENT_USER, UNINSTALL_REG_PATH)
    except FileNotFoundError:
        pass
    except Exception:
        pass


def read_installed_dir_from_registry() -> Path | None:
    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, UNINSTALL_REG_PATH) as key:
            val, _ = winreg.QueryValueEx(key, "InstallLocation")
            if val:
                return Path(str(val))
    except Exception:
        pass
    return None


@dataclass
class InstallOptions:
    install_dir: Path
    create_start_menu: bool = True
    create_desktop: bool = True
    launch_at_startup: bool = False
    install_ollama: bool = True
    install_model: bool = True
    download_assets: bool = True
    allow_lan: bool = True
    register_windows_app: bool = True
    port: int = DEFAULT_PORT


class InstallCancelled(Exception):
    pass


class CellTechInstallerEngine:
    def __init__(self, log_fn, progress_fn, cancel_event: threading.Event) -> None:
        self.log = log_fn
        self.progress = progress_fn
        self.cancel_event = cancel_event
        self._active_proc: subprocess.Popen | None = None

    def abort_active(self) -> None:
        self.cancel_event.set()
        proc = self._active_proc
        if proc and proc.poll() is None:
            try:
                proc.terminate()
            except Exception:
                pass

    def _check_cancel(self) -> None:
        if self.cancel_event.is_set():
            raise InstallCancelled("Installation cancelled by user.")

    def _download_file(self, url: str, dest: Path, label: str) -> Path:
        self._check_cancel()
        dest.parent.mkdir(parents=True, exist_ok=True)
        tmp = dest.with_suffix(dest.suffix + ".part")
        self.log(f"Downloading {label}...")
        req = urllib.request.Request(url, headers={"User-Agent": f"CellTech-Setup/{APP_VERSION}"})
        with urllib.request.urlopen(req, timeout=60) as resp, tmp.open("wb") as out:
            total = int(resp.headers.get("Content-Length") or 0)
            done = 0
            last_report = -1
            while True:
                self._check_cancel()
                chunk = resp.read(131072)
                if not chunk:
                    break
                out.write(chunk)
                done += len(chunk)
                if total > 0:
                    pct = int(done * 100 / total)
                    if pct >= last_report + 10 or pct == 100:
                        last_report = pct
                        self.log(f"  {label}: {pct}% ({done / 1048576:.1f} / {total / 1048576:.1f} MB)")
        tmp.replace(dest)
        return dest

    def _run_stream(self, cmd: list[str], cwd: Path | None = None, env: dict | None = None) -> None:
        self._check_cancel()
        merged_env = os.environ.copy()
        merged_env["PYTHONUTF8"] = "1"
        if env:
            merged_env.update(env)
        proc = subprocess.Popen(
            cmd,
            cwd=str(cwd) if cwd else None,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            stdin=subprocess.DEVNULL,
            creationflags=CREATE_NO_WINDOW,
            env=merged_env,
        )
        self._active_proc = proc
        last_pct_line = ""
        try:
            assert proc.stdout is not None
            buf = bytearray()
            while True:
                self._check_cancel()
                ch = proc.stdout.read(1)
                if not ch:
                    break
                if ch in (b"\n", b"\r"):
                    if buf:
                        line = ANSI_RE.sub("", buf.decode("utf-8", errors="replace")).strip()
                        buf.clear()
                        if line and line != last_pct_line:
                            # Throttle repetitive progress-bar lines while keeping key milestones
                            if "%" in line and ("pulling" in line.lower() or "downloading" in line.lower()):
                                m = re.search(r"(\d+)%", line)
                                bucket = f"{line.split(':')[0]}:{int(m.group(1)) // 5 * 5}%" if m else line
                                if bucket == last_pct_line:
                                    continue
                                last_pct_line = bucket
                            else:
                                last_pct_line = line
                            self.log(f"  {line}")
                else:
                    buf.extend(ch)
            if buf:
                line = ANSI_RE.sub("", buf.decode("utf-8", errors="replace")).strip()
                if line:
                    self.log(f"  {line}")
            rc = proc.wait()
            self._check_cancel()
            if rc != 0:
                raise RuntimeError(f"Command failed (exit code {rc}): {' '.join(cmd)}")
        finally:
            self._active_proc = None

    def _extract_payload(self, install_dir: Path) -> None:
        install_dir.mkdir(parents=True, exist_ok=True)
        payload_zip = resource_base() / "payload.zip"
        if payload_zip.exists():
            self.log(f"Extracting CellTech Studio files into {install_dir}...")
            with zipfile.ZipFile(payload_zip, "r") as zf:
                zf.extractall(install_dir)
        else:
            # Dev fallback when running celltech_setup.py directly from repo
            src_root = Path(__file__).resolve().parent.parent
            self.log(f"Copying CellTech Studio files from {src_root} into {install_dir}...")
            for rel in ("backend", "frontend", "assets", "model"):
                src = src_root / rel
                dst = install_dir / rel
                if src.exists():
                    shutil.copytree(src, dst, dirs_exist_ok=True)
            for fname in ("pyproject.toml", "README.md", "start.ps1"):
                src = src_root / fname
                if src.exists():
                    shutil.copy2(src, install_dir / fname)
            built_launcher = src_root / "dist" / "CellTech.exe"
            if built_launcher.exists():
                shutil.copy2(built_launcher, install_dir / "CellTech.exe")

        # Copy installer itself as Uninstall-CellTech.exe for Settings -> Installed Apps
        if getattr(sys, "frozen", False):
            self_exe = Path(sys.executable).resolve()
            dest_uninst = install_dir / "Uninstall-CellTech.exe"
            if self_exe != dest_uninst:
                shutil.copy2(self_exe, dest_uninst)

    def _ensure_uv(self, install_dir: Path) -> Path:
        uv_exe = find_uv_exe(install_dir)
        if uv_exe:
            self.log(f"Using uv: {uv_exe}")
            return uv_exe
        zip_path = install_dir / "bin" / "uv.zip"
        self._download_file(UV_WIN_ZIP_URL, zip_path, "uv package manager")
        with zipfile.ZipFile(zip_path, "r") as zf:
            for member in zf.namelist():
                if member.lower().endswith("uv.exe"):
                    out_path = install_dir / "bin" / "uv.exe"
                    out_path.parent.mkdir(parents=True, exist_ok=True)
                    with zf.open(member) as src, out_path.open("wb") as dst:
                        shutil.copyfileobj(src, dst)
                    break
        try:
            zip_path.unlink()
        except Exception:
            pass
        uv_exe = install_dir / "bin" / "uv.exe"
        if not uv_exe.exists():
            raise RuntimeError("Could not extract uv.exe from downloaded archive.")
        return uv_exe

    def _ensure_ollama(self) -> Path:
        exe = find_ollama_exe()
        if exe:
            self.log(f"Ollama detected: {exe}")
        else:
            tmp_setup = Path(tempfile.gettempdir()) / "OllamaSetup.exe"
            self._download_file(OLLAMA_SETUP_URL, tmp_setup, "Ollama for Windows")
            self.log("Installing Ollama silently (this may take 1-2 minutes)...")
            self._run_stream([str(tmp_setup), "/VERYSILENT", "/NORESTART"])
            try:
                tmp_setup.unlink()
            except Exception:
                pass
            exe = find_ollama_exe()
            if not exe:
                raise RuntimeError(
                    "Ollama installation finished but ollama.exe was not found. "
                    "Please restart your PC or install Ollama from https://ollama.com."
                )

        if not is_ollama_online():
            self.log("Starting local Ollama service...")
            subprocess.Popen(
                [str(exe), "serve"],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                stdin=subprocess.DEVNULL,
                creationflags=CREATE_NO_WINDOW,
            )
            deadline = time.monotonic() + 25.0
            while time.monotonic() < deadline:
                self._check_cancel()
                if is_ollama_online(timeout=1.2):
                    break
                time.sleep(0.5)
        if not is_ollama_online():
            raise RuntimeError("Ollama service did not respond on http://127.0.0.1:11434.")
        self.log("Ollama service is online.")
        return exe

    def install(self, opts: InstallOptions) -> dict:
        install_dir = opts.install_dir.resolve()
        self.progress(4, "Preparing installation...")
        self.log(f"Installing {APP_NAME} v{APP_VERSION} to {install_dir}")

        # 1. Stop running instance & extract app payload
        stop_running_celltech(install_dir, opts.port)
        self.progress(12, "Extracting application files...")
        self._extract_payload(install_dir)

        cfg = {
            "host": "0.0.0.0" if opts.allow_lan else "127.0.0.1",
            "port": opts.port,
            "install_dir": str(install_dir),
            "version": APP_VERSION,
        }
        (install_dir / "config.json").write_text(json.dumps(cfg, indent=2), encoding="utf-8")

        # 2. Ensure uv + create Python 3.12 virtual environment + install dependencies
        self.progress(22, "Setting up Python environment (uv)...")
        uv_exe = self._ensure_uv(install_dir)
        venv_dir = install_dir / ".venv"
        venv_py = venv_dir / "Scripts" / "python.exe"
        if not venv_py.exists():
            self.log("Creating managed Python 3.12 virtual environment...")
            self._run_stream([str(uv_exe), "venv", "--python", "3.12", str(venv_dir)], cwd=install_dir)
        self.progress(36, "Installing CellTech Python packages (FastAPI, NumPy, RDKit)...")
        self._run_stream(
            [str(uv_exe), "pip", "install", "--python", str(venv_py), "--no-progress", "-e", str(install_dir)],
            cwd=install_dir,
        )

        # 3. Ollama & CellGemma E4B model
        model_status = "Skipped"
        if opts.install_ollama or opts.install_model:
            self.progress(52, "Checking Ollama runtime...")
            ollama_exe = find_ollama_exe()
            if not ollama_exe and opts.install_ollama:
                ollama_exe = self._ensure_ollama()
            elif ollama_exe:
                ollama_exe = self._ensure_ollama()

            if opts.install_model:
                if not ollama_exe:
                    raise RuntimeError("Ollama is not installed. Enable 'Install Ollama automatically' and retry.")
                if has_cellgemma_model(ollama_exe):
                    self.log(f"{MODEL_NAME}:latest is already installed - skipping download.")
                    model_status = f"{MODEL_NAME}:latest (Already installed)"
                else:
                    self.progress(62, f"Downloading {MODEL_NAME} (~6.8 GB) via Ollama...")
                    self.log(f"Pulling {HF_GGUF_REF} (this is ~6.8 GB and may take several minutes)...")
                    self._run_stream([str(ollama_exe), "pull", HF_GGUF_REF])
                    modelfile = install_dir / "model" / "Modelfile.cellgemma-e4b"
                    self.progress(76, f"Registering {MODEL_NAME} Gemma 4 raw-mode Modelfile...")
                    self._run_stream([str(ollama_exe), "create", MODEL_NAME, "-f", str(modelfile)], cwd=install_dir)
                    model_status = f"{MODEL_NAME}:latest (Installed)"

        # 4. Pre-download official CellGemma reference datasets & Stage 2 decoders (~94 MB)
        assets_status = "Deferred (download in app banner)"
        if opts.download_assets:
            self.progress(82, "Pre-downloading official CellGemma datasets & Stage 2 decoders (~94 MB)...")
            self._run_stream(
                [
                    str(venv_py),
                    "-c",
                    "from backend.assets_manager import AssetsManager; "
                    "m = AssetsManager(); "
                    "print('Assets cached:', m.ensure_core_assets()['ready'])",
                ],
                cwd=install_dir,
            )
            assets_status = "Ready (~94 MB cached)"

        # 5. Create shortcuts & Startup entry
        self.progress(92, "Creating shortcuts and Windows registration...")
        launcher_exe = install_dir / "CellTech.exe"
        icon_path = install_dir / "assets" / "icon.ico"
        target_exe = launcher_exe if launcher_exe.exists() else venv_py
        target_args = "" if launcher_exe.exists() else "-m uvicorn backend.main:app --host 0.0.0.0 --port 8765"

        shortcuts_created = []
        if opts.create_start_menu:
            sm_dir = start_menu_folder()
            create_shortcut(
                sm_dir / f"{APP_NAME}.lnk",
                target_exe,
                arguments=target_args,
                working_dir=install_dir,
                icon_path=icon_path,
                description="Launch CellTech / CellGemma Studio (Local)",
            )
            shortcuts_created.append("Start Menu (Pin to Start ready)")
            uninst_exe = install_dir / "Uninstall-CellTech.exe"
            if uninst_exe.exists():
                create_shortcut(
                    sm_dir / "Uninstall CellTech.lnk",
                    uninst_exe,
                    arguments="--uninstall",
                    working_dir=install_dir,
                    icon_path=icon_path,
                    description="Uninstall CellTech Studio",
                )

        if opts.create_desktop:
            create_shortcut(
                desktop_folder() / f"{APP_NAME}.lnk",
                target_exe,
                arguments=target_args,
                working_dir=install_dir,
                icon_path=icon_path,
                description="Launch CellTech / CellGemma Studio (Local)",
            )
            shortcuts_created.append("Desktop")

        startup_lnk = startup_folder() / f"{APP_NAME}.lnk"
        if opts.launch_at_startup:
            create_shortcut(
                startup_lnk,
                target_exe,
                arguments="--background" if launcher_exe.exists() else target_args,
                working_dir=install_dir,
                icon_path=icon_path,
                description="Start CellTech Studio quietly in background at login",
            )
            shortcuts_created.append("Windows Startup (silent tray)")
        elif startup_lnk.exists():
            try:
                startup_lnk.unlink()
            except Exception:
                pass

        if opts.register_windows_app and (install_dir / "Uninstall-CellTech.exe").exists():
            write_uninstall_registry(install_dir)

        self.progress(100, "Installation complete.")
        self.log("CellTech Studio installation finished cleanly.")
        return {
            "install_dir": str(install_dir),
            "launcher": str(launcher_exe),
            "model_status": model_status,
            "assets_status": assets_status,
            "shortcuts": shortcuts_created,
            "host": cfg["host"],
            "port": opts.port,
        }

    def uninstall(
        self,
        install_dir: Path,
        delete_runs: bool = False,
        remove_model: bool = False,
        remove_shortcuts: bool = True,
        remove_registry: bool = True,
    ) -> None:
        install_dir = install_dir.resolve()
        port = DEFAULT_PORT
        cfg_file = install_dir / "config.json"
        if cfg_file.exists():
            try:
                port = int(json.loads(cfg_file.read_text(encoding="utf-8")).get("port", DEFAULT_PORT))
            except Exception:
                pass
        self.progress(10, "Stopping CellTech Studio...")
        self.log(f"Uninstalling {APP_NAME} from {install_dir}...")
        stop_running_celltech(install_dir, port=port)

        if remove_shortcuts:
            self.progress(30, "Removing shortcuts and startup entries...")
            for p in (
                desktop_folder() / f"{APP_NAME}.lnk",
                startup_folder() / f"{APP_NAME}.lnk",
            ):
                if p.exists():
                    try:
                        p.unlink()
                        self.log(f"Removed {p}")
                    except Exception:
                        pass
            sm_dir = start_menu_folder()
            if sm_dir.exists():
                shutil.rmtree(sm_dir, ignore_errors=True)
                self.log(f"Removed {sm_dir}")

        if remove_registry:
            remove_uninstall_registry()
            self.log("Removed Windows Installed Apps registration.")

        if remove_model:
            ollama_exe = find_ollama_exe()
            if ollama_exe and has_cellgemma_model(ollama_exe):
                self.progress(55, f"Removing Ollama model {MODEL_NAME}...")
                try:
                    self._run_stream([str(ollama_exe), "rm", MODEL_NAME])
                except Exception as exc:
                    self.log(f"Warning: could not remove Ollama model: {exc}")

        self.progress(75, "Removing installed files...")
        self_exe = Path(sys.executable).resolve() if getattr(sys, "frozen", False) else None
        if install_dir.exists():
            for child in list(install_dir.iterdir()):
                if not delete_runs and child.name.lower() == "data":
                    self.log(f"Preserving saved runs folder: {child}")
                    continue
                if self_exe and child.resolve() == self_exe:
                    continue
                try:
                    if child.is_dir():
                        shutil.rmtree(child, ignore_errors=True)
                    else:
                        child.unlink(missing_ok=True)
                except Exception as exc:
                    self.log(f"Note: deferred cleanup for {child.name}: {exc}")

        # Schedule self-delete of Uninstall-CellTech.exe via a self-removing temp .cmd (avoids list2cmdline quote escaping)
        if self_exe and install_dir in self_exe.parents:
            cleanup_bat = Path(tempfile.gettempdir()) / f"celltech_cleanup_{os.getpid()}.cmd"
            remove_dir = delete_runs or not (install_dir / "data").exists()
            bat_lines = [
                "@echo off",
                "for /L %%i in (1,1,10) do (",
                f'  if exist "{self_exe}" (',
                "    ping -n 2 127.0.0.1 >nul",
                f'    del /f /q "{self_exe}" >nul 2>&1',
                "  )",
                ")",
            ]
            if remove_dir:
                bat_lines.append(f'rmdir /s /q "{install_dir}" >nul 2>&1')
            bat_lines.append('del /f /q "%~f0" >nul 2>&1')
            cleanup_bat.write_text("\r\n".join(bat_lines) + "\r\n", encoding="utf-8")
            subprocess.Popen(
                ["cmd.exe", "/c", str(cleanup_bat)],
                cwd=tempfile.gettempdir(),
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                stdin=subprocess.DEVNULL,
                creationflags=CREATE_NO_WINDOW,
            )
        elif delete_runs or not (install_dir / "data").exists():
            shutil.rmtree(install_dir, ignore_errors=True)

        self.progress(100, "Uninstall complete.")
        self.log("CellTech Studio has been uninstalled.")


def enable_high_dpi() -> None:
    try:
        ctypes.windll.shcore.SetProcessDpiAwareness(1)
    except Exception:
        try:
            ctypes.windll.user32.SetProcessDPIAware()
        except Exception:
            pass


def run_gui_installer(initial_dir: Path | None = None) -> int:
    import tkinter as tk
    from tkinter import filedialog, messagebox, ttk

    enable_high_dpi()
    root = tk.Tk()
    root.title(f"{APP_NAME} Setup ({APP_VERSION})")
    root.geometry("690x660")
    root.minsize(640, 610)
    root.resizable(False, False)

    # Set custom icon
    for cand in (
        resource_base() / "assets" / "icon.ico",
        Path(__file__).resolve().parent.parent / "assets" / "icon.ico",
    ):
        if cand.exists():
            try:
                root.iconbitmap(str(cand))
                break
            except Exception:
                pass

    # Palette (dark studio theme matching CellTech)
    BG = "#11111b"
    CARD = "#1b1b2b"
    CARD_BORDER = "#353752"
    TEXT = "#e5eaf8"
    MUTED = "#9ea7c8"
    CYAN = "#38f2ff"
    GREEN = "#3ef5a7"
    YELLOW = "#fcee0a"
    BTN_BG = "#282942"

    root.configure(bg=BG)
    style = ttk.Style(root)
    try:
        style.theme_use("clam")
    except Exception:
        pass
    style.configure("TProgressbar", troughcolor="#141422", background=CYAN, bordercolor=CARD_BORDER, lightcolor=CYAN, darkcolor=CYAN)

    # Center on screen
    root.update_idletasks()
    sw, sh = root.winfo_screenwidth(), root.winfo_screenheight()
    root.geometry(f"690x660+{(sw - 690) // 2}+{max(24, (sh - 660) // 2)}")

    # Header bar
    header = tk.Frame(root, bg="#161626", height=74)
    header.pack(fill="x", side="top")
    header.pack_propagate(False)
    tk.Frame(header, bg=CYAN, height=2).pack(fill="x", side="bottom")

    title_col = tk.Frame(header, bg="#161626")
    title_col.pack(side="left", padx=22, pady=12)
    tk.Label(
        title_col, text="CELLTECH STUDIO SETUP", bg="#161626", fg=TEXT,
        font=("Segoe UI", 14, "bold"),
    ).pack(anchor="w")
    tk.Label(
        title_col, text="Local CellGemma E4B Single-Cell Perturbation & Sequence Lab",
        bg="#161626", fg=MUTED, font=("Segoe UI", 9),
    ).pack(anchor="w")
    tk.Label(
        header, text=f"v{APP_VERSION}", bg="#23243b", fg=CYAN,
        font=("Consolas", 9, "bold"), padx=10, pady=4,
    ).pack(side="right", padx=22)

    body = tk.Frame(root, bg=BG)
    body.pack(fill="both", expand=True, padx=22, pady=16)

    # State vars
    install_dir_var = tk.StringVar(value=str(initial_dir or read_installed_dir_from_registry() or default_install_dir()))
    var_start_menu = tk.BooleanVar(value=True)
    var_desktop = tk.BooleanVar(value=True)
    var_startup = tk.BooleanVar(value=False)
    var_ollama = tk.BooleanVar(value=True)
    var_model = tk.BooleanVar(value=True)
    var_assets = tk.BooleanVar(value=True)
    var_lan = tk.BooleanVar(value=True)
    var_launch_now = tk.BooleanVar(value=True)

    # Environment detection (fast local check)
    ollama_found = find_ollama_exe() is not None
    model_found = has_cellgemma_model() if ollama_found else False
    uv_found = find_uv_exe() is not None

    # ---- PAGE 1: OPTIONS ----
    page_opts = tk.Frame(body, bg=BG)

    # Status strip
    status_card = tk.Frame(page_opts, bg=CARD, highlightbackground=CARD_BORDER, highlightthickness=1)
    status_card.pack(fill="x", pady=(0, 12))
    status_row = tk.Frame(status_card, bg=CARD)
    status_row.pack(fill="x", padx=14, pady=9)

    def add_badge(parent, label, ok, ok_txt, missing_txt):
        f = tk.Frame(parent, bg=CARD)
        f.pack(side="left", expand=True, fill="x")
        tk.Label(f, text=label, bg=CARD, fg=MUTED, font=("Segoe UI", 8, "bold")).pack(anchor="w")
        tk.Label(
            f,
            text=ok_txt if ok else missing_txt,
            bg=CARD,
            fg=GREEN if ok else YELLOW,
            font=("Segoe UI", 9, "bold"),
        ).pack(anchor="w")

    add_badge(status_row, "OLLAMA RUNTIME", ollama_found, "Detected", "Will auto-install")
    add_badge(status_row, "CELLGEMMA E4B MODEL", model_found, "Installed (6.8 GB)", "Will install (6.8 GB)")
    add_badge(status_row, "PYTHON / UV", uv_found, "uv Ready", "Auto-provision Python 3.12")

    # Install Location card
    loc_card = tk.Frame(page_opts, bg=CARD, highlightbackground=CARD_BORDER, highlightthickness=1)
    loc_card.pack(fill="x", pady=(0, 12))
    loc_in = tk.Frame(loc_card, bg=CARD)
    loc_in.pack(fill="x", padx=14, pady=10)
    tk.Label(loc_in, text="Install Folder (no administrator rights required)", bg=CARD, fg=TEXT, font=("Segoe UI", 9, "bold")).pack(anchor="w", pady=(0, 5))
    path_row = tk.Frame(loc_in, bg=CARD)
    path_row.pack(fill="x")
    tk.Entry(
        path_row, textvariable=install_dir_var, bg="#10101a", fg=TEXT, insertbackground=CYAN,
        relief="flat", highlightbackground=CARD_BORDER, highlightthickness=1, font=("Consolas", 9),
    ).pack(side="left", fill="x", expand=True, ipady=5, padx=(0, 8))

    def browse_dir():
        chosen = filedialog.askdirectory(initialdir=install_dir_var.get(), title="Select CellTech Install Folder")
        if chosen:
            install_dir_var.set(chosen)

    tk.Button(
        path_row, text="Browse...", command=browse_dir, bg=BTN_BG, fg=TEXT,
        activebackground="#353758", activeforeground=TEXT, relief="flat", padx=12, pady=4,
        font=("Segoe UI", 9), cursor="hand2",
    ).pack(side="right")

    # Shortcuts & Startup card
    sc_card = tk.Frame(page_opts, bg=CARD, highlightbackground=CARD_BORDER, highlightthickness=1)
    sc_card.pack(fill="x", pady=(0, 12))
    sc_in = tk.Frame(sc_card, bg=CARD)
    sc_in.pack(fill="x", padx=14, pady=10)
    tk.Label(sc_in, text="Shortcuts & Startup", bg=CARD, fg=CYAN, font=("Segoe UI", 9, "bold")).pack(anchor="w", pady=(0, 4))

    def make_cb(parent, text, var):
        cb = tk.Checkbutton(
            parent, text=text, variable=var, bg=CARD, fg=TEXT, selectcolor="#10101a",
            activebackground=CARD, activeforeground=TEXT, font=("Segoe UI", 9), anchor="w",
        )
        cb.pack(fill="x", pady=1)
        return cb

    make_cb(sc_in, "Create Start Menu shortcut (pin to Start via right-click -> Pin to Start)", var_start_menu)
    make_cb(sc_in, "Create Desktop shortcut", var_desktop)
    make_cb(sc_in, "Launch CellTech quietly in background when Windows starts", var_startup)

    # Components & Network card
    comp_card = tk.Frame(page_opts, bg=CARD, highlightbackground=CARD_BORDER, highlightthickness=1)
    comp_card.pack(fill="x", pady=(0, 12))
    comp_in = tk.Frame(comp_card, bg=CARD)
    comp_in.pack(fill="x", padx=14, pady=10)
    tk.Label(comp_in, text="Model, Datasets & Network", bg=CARD, fg=CYAN, font=("Segoe UI", 9, "bold")).pack(anchor="w", pady=(0, 4))

    make_cb(comp_in, "Install Ollama automatically if not found on this PC", var_ollama)
    model_lbl = (
        "CellGemma E4B model (already installed — will skip download)"
        if model_found
        else "Download & install CellGemma E4B model via Ollama (~6.8 GB)"
    )
    make_cb(comp_in, model_lbl, var_model)
    make_cb(comp_in, "Pre-download official CellGemma reference datasets & decoders (~94 MB)", var_assets)
    make_cb(comp_in, "Allow Local Network (LAN / phone) access on port 8765 (uncheck for This PC only)", var_lan)

    # Bottom buttons on Page 1
    opt_btns = tk.Frame(page_opts, bg=BG)
    opt_btns.pack(fill="x", side="bottom", pady=(6, 0))
    tk.Button(
        opt_btns, text="Cancel", command=root.destroy, bg=BTN_BG, fg=MUTED,
        activebackground="#353758", activeforeground=TEXT, relief="flat", padx=18, pady=8,
        font=("Segoe UI", 9), cursor="hand2",
    ).pack(side="left")

    # ---- PAGE 2: PROGRESS ----
    page_prog = tk.Frame(body, bg=BG)
    prog_status_var = tk.StringVar(value="Preparing installation...")
    tk.Label(page_prog, textvariable=prog_status_var, bg=BG, fg=TEXT, font=("Segoe UI", 10, "bold")).pack(anchor="w", pady=(4, 8))
    pbar = ttk.Progressbar(page_prog, mode="determinate", maximum=100, length=620)
    pbar.pack(fill="x", pady=(0, 12))

    log_frame = tk.Frame(page_prog, bg="#0d0d16", highlightbackground=CARD_BORDER, highlightthickness=1)
    log_frame.pack(fill="both", expand=True)
    log_text = tk.Text(
        log_frame, bg="#0d0d16", fg="#cfd8f6", font=("Consolas", 8.5),
        relief="flat", wrap="word", state="disabled", padx=10, pady=8,
    )
    log_scroll = tk.Scrollbar(log_frame, command=log_text.yview)
    log_text.configure(yscrollcommand=log_scroll.set)
    log_scroll.pack(side="right", fill="y")
    log_text.pack(side="left", fill="both", expand=True)

    prog_btns = tk.Frame(page_prog, bg=BG)
    prog_btns.pack(fill="x", pady=(12, 0))

    # ---- PAGE 3: DONE ----
    page_done = tk.Frame(body, bg=BG)
    tk.Label(page_done, text="CellTech Studio Is Ready", bg=BG, fg=GREEN, font=("Segoe UI", 15, "bold")).pack(anchor="w", pady=(8, 6))
    done_summary_var = tk.StringVar(value="")
    done_card = tk.Frame(page_done, bg=CARD, highlightbackground=CARD_BORDER, highlightthickness=1)
    done_card.pack(fill="x", pady=(4, 14))
    tk.Label(
        done_card, textvariable=done_summary_var, bg=CARD, fg=TEXT, justify="left",
        font=("Consolas", 9), padx=14, pady=12,
    ).pack(anchor="w", fill="x")

    tip_card = tk.Frame(page_done, bg="#172230", highlightbackground=CYAN, highlightthickness=1)
    tip_card.pack(fill="x", pady=(0, 16))
    tk.Label(
        tip_card,
        text="Tip — Pin to Start: Press the Windows key, type 'CellTech Studio', right-click it, and click Pin to Start.",
        bg="#172230", fg=TEXT, justify="left", wraplength=600, font=("Segoe UI", 9), padx=14, pady=10,
    ).pack(anchor="w")

    tk.Checkbutton(
        page_done, text="Launch CellTech Studio now", variable=var_launch_now,
        bg=BG, fg=TEXT, selectcolor="#10101a", activebackground=BG, activeforeground=TEXT,
        font=("Segoe UI", 10, "bold"),
    ).pack(anchor="w", pady=(0, 12))

    done_result: dict = {}

    def on_finish():
        if var_launch_now.get() and done_result.get("launcher"):
            launcher = Path(done_result["launcher"])
            if launcher.exists():
                subprocess.Popen([str(launcher)], cwd=str(launcher.parent), creationflags=CREATE_NO_WINDOW)
        root.destroy()

    tk.Button(
        page_done, text="Finish", command=on_finish, bg=CYAN, fg="#0b0e18",
        activebackground="#76f7ff", activeforeground="#0b0e18", relief="flat",
        padx=28, pady=9, font=("Segoe UI", 10, "bold"), cursor="hand2",
    ).pack(side="right", pady=(6, 0))

    cancel_event = threading.Event()
    engine_holder: list[CellTechInstallerEngine] = []

    def append_log(msg: str):
        def _do():
            log_text.configure(state="normal")
            log_text.insert("end", msg + "\n")
            log_text.see("end")
            log_text.configure(state="disabled")
        root.after(0, _do)

    def set_progress(pct: int, msg: str):
        def _do():
            pbar["value"] = pct
            prog_status_var.set(msg)
        root.after(0, _do)

    def cancel_install():
        if engine_holder:
            engine_holder[0].abort_active()
        cancel_btn.configure(state="disabled", text="Cancelling...")

    cancel_btn = tk.Button(
        prog_btns, text="Cancel", command=cancel_install, bg=BTN_BG, fg=TEXT,
        activebackground="#353758", activeforeground=TEXT, relief="flat", padx=18, pady=7,
        font=("Segoe UI", 9), cursor="hand2",
    )
    cancel_btn.pack(side="right")

    def start_install():
        target = Path(install_dir_var.get().strip())
        if not str(target):
            messagebox.showerror(APP_NAME, "Please choose an install folder.")
            return
        opts = InstallOptions(
            install_dir=target,
            create_start_menu=var_start_menu.get(),
            create_desktop=var_desktop.get(),
            launch_at_startup=var_startup.get(),
            install_ollama=var_ollama.get(),
            install_model=var_model.get(),
            download_assets=var_assets.get(),
            allow_lan=var_lan.get(),
        )
        page_opts.pack_forget()
        page_prog.pack(fill="both", expand=True)

        cancel_event.clear()
        eng = CellTechInstallerEngine(append_log, set_progress, cancel_event)
        engine_holder.clear()
        engine_holder.append(eng)

        def worker():
            try:
                res = eng.install(opts)
                done_result.update(res)
                lan_ip = detect_lan_ip() if res["host"] == "0.0.0.0" else None
                lines = [
                    f"Install Folder : {res['install_dir']}",
                    f"Local URL      : http://127.0.0.1:{res['port']}",
                ]
                if lan_ip:
                    lines.append(f"Network (LAN)  : http://{lan_ip}:{res['port']}")
                lines.extend([
                    f"CellGemma Model: {res['model_status']}",
                    f"Reference Data : {res['assets_status']}",
                    f"Shortcuts      : {', '.join(res['shortcuts']) if res['shortcuts'] else 'None'}",
                ])

                def _show_done():
                    done_summary_var.set("\n".join(lines))
                    page_prog.pack_forget()
                    page_done.pack(fill="both", expand=True)

                root.after(0, _show_done)
            except InstallCancelled as exc:
                append_log(str(exc))
                root.after(0, lambda: (messagebox.showinfo(APP_NAME, "Installation was cancelled."), root.destroy()))
            except Exception as exc:
                append_log(f"\nERROR: {exc}")
                def _on_err():
                    cancel_btn.configure(state="normal", text="Close", command=root.destroy)
                    messagebox.showerror(f"{APP_NAME} Setup Error", str(exc))
                root.after(0, _on_err)

        threading.Thread(target=worker, daemon=True).start()

    tk.Button(
        opt_btns, text="Install CellTech", command=start_install, bg=CYAN, fg="#0b0e18",
        activebackground="#76f7ff", activeforeground="#0b0e18", relief="flat",
        padx=24, pady=8, font=("Segoe UI", 10, "bold"), cursor="hand2",
    ).pack(side="right")

    page_opts.pack(fill="both", expand=True)
    root.mainloop()
    return 0


def run_gui_uninstaller(install_dir: Path) -> int:
    import tkinter as tk
    from tkinter import messagebox, ttk

    enable_high_dpi()
    root = tk.Tk()
    root.title(f"Uninstall {APP_NAME}")
    root.geometry("520x350")
    root.resizable(False, False)

    BG, CARD, BORDER, TEXT, MUTED, DANGER, BTN = "#11111b", "#1b1b2b", "#353752", "#e5eaf8", "#9ea7c8", "#ff3b6b", "#282942"
    root.configure(bg=BG)

    for cand in (install_dir / "assets" / "icon.ico", resource_base() / "assets" / "icon.ico"):
        if cand.exists():
            try:
                root.iconbitmap(str(cand))
                break
            except Exception:
                pass

    root.update_idletasks()
    sw, sh = root.winfo_screenwidth(), root.winfo_screenheight()
    root.geometry(f"520x350+{(sw - 520) // 2}+{max(40, (sh - 350) // 2)}")

    body = tk.Frame(root, bg=BG)
    body.pack(fill="both", expand=True, padx=22, pady=18)
    tk.Label(body, text=f"Uninstall {APP_NAME}", bg=BG, fg=TEXT, font=("Segoe UI", 13, "bold")).pack(anchor="w")
    tk.Label(body, text=f"Location: {install_dir}", bg=BG, fg=MUTED, font=("Consolas", 8.5)).pack(anchor="w", pady=(2, 12))

    card = tk.Frame(body, bg=CARD, highlightbackground=BORDER, highlightthickness=1)
    card.pack(fill="x", pady=(0, 14))
    inner = tk.Frame(card, bg=CARD)
    inner.pack(fill="x", padx=14, pady=10)

    var_del_runs = tk.BooleanVar(value=False)
    var_del_model = tk.BooleanVar(value=False)
    tk.Checkbutton(
        inner, text="Also delete my saved prediction runs (data/runs)", variable=var_del_runs,
        bg=CARD, fg=TEXT, selectcolor="#10101a", activebackground=CARD, activeforeground=TEXT, font=("Segoe UI", 9),
    ).pack(anchor="w", pady=2)
    tk.Checkbutton(
        inner, text=f"Also remove Ollama model ({MODEL_NAME}, ~6.8 GB)", variable=var_del_model,
        bg=CARD, fg=TEXT, selectcolor="#10101a", activebackground=CARD, activeforeground=TEXT, font=("Segoe UI", 9),
    ).pack(anchor="w", pady=2)

    status_var = tk.StringVar(value="Ready to remove CellTech Studio, shortcuts, and startup entries.")
    tk.Label(body, textvariable=status_var, bg=BG, fg=MUTED, font=("Segoe UI", 9)).pack(anchor="w", pady=(0, 8))
    pbar = ttk.Progressbar(body, mode="determinate", maximum=100)
    pbar.pack(fill="x", pady=(0, 14))

    btns = tk.Frame(body, bg=BG)
    btns.pack(fill="x", side="bottom")
    cancel_b = tk.Button(btns, text="Cancel", command=root.destroy, bg=BTN, fg=TEXT, relief="flat", padx=16, pady=7, cursor="hand2")
    cancel_b.pack(side="left")

    def do_uninstall():
        uninst_b.configure(state="disabled")
        cancel_b.configure(state="disabled")
        eng = CellTechInstallerEngine(
            lambda m: root.after(0, lambda: status_var.set(m)),
            lambda p, m: root.after(0, lambda: (pbar.configure(value=p), status_var.set(m))),
            threading.Event(),
        )

        def worker():
            try:
                eng.uninstall(install_dir, delete_runs=var_del_runs.get(), remove_model=var_del_model.get())
                root.after(0, lambda: (messagebox.showinfo(APP_NAME, f"{APP_NAME} has been uninstalled."), root.destroy()))
            except Exception as exc:
                root.after(0, lambda: (messagebox.showerror(APP_NAME, str(exc)), root.destroy()))

        threading.Thread(target=worker, daemon=True).start()

    uninst_b = tk.Button(
        btns, text="Uninstall", command=do_uninstall, bg=DANGER, fg="#ffffff",
        activebackground="#ff6389", activeforeground="#ffffff", relief="flat",
        padx=22, pady=7, font=("Segoe UI", 9, "bold"), cursor="hand2",
    )
    uninst_b.pack(side="right")

    root.mainloop()
    return 0


def main() -> int:
    exe_stem = Path(sys.executable if getattr(sys, "frozen", False) else __file__).stem.lower()
    default_uninstall = exe_stem.startswith("uninstall")

    parser = argparse.ArgumentParser(description="CellTech Studio Setup & Uninstaller")
    parser.add_argument("--uninstall", action="store_true", default=default_uninstall)
    parser.add_argument("--silent", action="store_true", help="Run headless without GUI (useful for automation/CI)")
    parser.add_argument("--install-dir", type=str, default=None)
    parser.add_argument("--port", type=int, default=DEFAULT_PORT)
    parser.add_argument("--no-start-menu", action="store_true")
    parser.add_argument("--no-desktop", action="store_true")
    parser.add_argument("--startup", action="store_true")
    parser.add_argument("--no-ollama", action="store_true")
    parser.add_argument("--no-model", action="store_true")
    parser.add_argument("--no-assets", action="store_true")
    parser.add_argument("--localhost-only", action="store_true")
    parser.add_argument("--no-registry", action="store_true")
    parser.add_argument("--delete-runs", action="store_true")
    parser.add_argument("--remove-model", action="store_true")
    parser.add_argument("--no-shortcuts", action="store_true")
    args = parser.parse_args()

    if args.uninstall:
        target_dir = (
            Path(args.install_dir)
            if args.install_dir
            else (
                Path(sys.executable).resolve().parent
                if getattr(sys, "frozen", False) and exe_stem.startswith("uninstall")
                else (read_installed_dir_from_registry() or default_install_dir())
            )
        )
        if args.silent:
            eng = CellTechInstallerEngine(
                lambda m: print(m, flush=True),
                lambda p, m: print(f"[{p:3d}%] {m}", flush=True),
                threading.Event(),
            )
            eng.uninstall(
                target_dir,
                delete_runs=args.delete_runs,
                remove_model=args.remove_model,
                remove_shortcuts=not args.no_shortcuts,
                remove_registry=not args.no_registry,
            )
            return 0
        return run_gui_uninstaller(target_dir)

    if args.silent:
        opts = InstallOptions(
            install_dir=Path(args.install_dir) if args.install_dir else default_install_dir(),
            create_start_menu=not args.no_start_menu,
            create_desktop=not args.no_desktop,
            launch_at_startup=args.startup,
            install_ollama=not args.no_ollama,
            install_model=not args.no_model,
            download_assets=not args.no_assets,
            allow_lan=not args.localhost_only,
            register_windows_app=not args.no_registry,
            port=args.port,
        )
        eng = CellTechInstallerEngine(
            lambda m: print(m, flush=True),
            lambda p, m: print(f"[{p:3d}%] {m}", flush=True),
            threading.Event(),
        )
        res = eng.install(opts)
        print(json.dumps(res, indent=2), flush=True)
        return 0

    return run_gui_installer(Path(args.install_dir) if args.install_dir else None)


if __name__ == "__main__":
    raise SystemExit(main())
