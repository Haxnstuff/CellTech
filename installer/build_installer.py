"""Builds standalone CellTech.exe launcher and self-contained CellTech-Setup.exe installer."""

from __future__ import annotations

import hashlib
import shutil
import subprocess
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DIST_DIR = ROOT / "dist"
BUILD_DIR = ROOT / "build"
INSTALLER_DIR = ROOT / "installer"
ICON_PATH = ROOT / "assets" / "icon.ico"
PAYLOAD_ZIP = BUILD_DIR / "payload.zip"

INCLUDE_DIRS = ("backend", "frontend", "model")
INCLUDE_FILES = (
    "assets/icon.svg",
    "assets/icon.ico",
    "pyproject.toml",
    "README.md",
    "start.ps1",
)
SKIP_DIR_NAMES = {"__pycache__", ".pytest_cache", ".venv", ".cache", ".git", "node_modules"}
SKIP_SUFFIXES = {".pyc", ".pyo", ".tmp", ".log"}


def run(cmd: list[str]) -> None:
    print(">>", " ".join(cmd), flush=True)
    res = subprocess.run(cmd, cwd=str(ROOT))
    if res.returncode != 0:
        raise SystemExit(f"Build step failed with exit code {res.returncode}")


def build_payload_zip(launcher_exe: Path) -> Path:
    BUILD_DIR.mkdir(parents=True, exist_ok=True)
    if PAYLOAD_ZIP.exists():
        PAYLOAD_ZIP.unlink()

    file_count = 0
    with zipfile.ZipFile(PAYLOAD_ZIP, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
        for rel_dir in INCLUDE_DIRS:
            base = ROOT / rel_dir
            if not base.exists():
                continue
            for p in sorted(base.rglob("*")):
                if not p.is_file():
                    continue
                if any(part in SKIP_DIR_NAMES for part in p.parts):
                    continue
                if p.suffix.lower() in SKIP_SUFFIXES:
                    continue
                arc = p.relative_to(ROOT).as_posix()
                zf.write(p, arc)
                file_count += 1

        for rel_file in INCLUDE_FILES:
            p = ROOT / rel_file
            if p.exists():
                zf.write(p, rel_file)
                file_count += 1

        zf.write(launcher_exe, "CellTech.exe")
        file_count += 1

    size_mb = PAYLOAD_ZIP.stat().st_size / (1024 * 1024)
    print(f"Packed {PAYLOAD_ZIP.name}: {file_count} files ({size_mb:.2f} MB)", flush=True)
    return PAYLOAD_ZIP


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(131072), b""):
            h.update(chunk)
    return h.hexdigest()


def main() -> int:
    if not ICON_PATH.exists():
        raise SystemExit(f"Missing icon: {ICON_PATH}")

    DIST_DIR.mkdir(parents=True, exist_ok=True)
    BUILD_DIR.mkdir(parents=True, exist_ok=True)

    # 1. Build windowless CellTech.exe tray launcher
    run([
        sys.executable,
        "-m",
        "PyInstaller",
        "--noconfirm",
        "--clean",
        "--onefile",
        "--windowed",
        "--name",
        "CellTech",
        "--icon",
        str(ICON_PATH),
        "--distpath",
        str(DIST_DIR),
        "--workpath",
        str(BUILD_DIR / "launcher"),
        "--specpath",
        str(BUILD_DIR / "specs"),
        str(INSTALLER_DIR / "celltech_launcher.py"),
    ])

    launcher_exe = DIST_DIR / "CellTech.exe"
    if not launcher_exe.exists():
        raise SystemExit("CellTech.exe was not created.")

    # 2. Bundle clean repo payload + CellTech.exe into payload.zip
    build_payload_zip(launcher_exe)

    # 3. Build self-contained CellTech-Setup.exe GUI installer
    run([
        sys.executable,
        "-m",
        "PyInstaller",
        "--noconfirm",
        "--clean",
        "--onefile",
        "--windowed",
        "--name",
        "CellTech-Setup",
        "--icon",
        str(ICON_PATH),
        "--add-data",
        f"{PAYLOAD_ZIP};.",
        "--add-data",
        f"{ICON_PATH};assets",
        "--distpath",
        str(DIST_DIR),
        "--workpath",
        str(BUILD_DIR / "setup"),
        "--specpath",
        str(BUILD_DIR / "specs"),
        str(INSTALLER_DIR / "celltech_setup.py"),
    ])

    setup_exe = DIST_DIR / "CellTech-Setup.exe"
    if not setup_exe.exists():
        raise SystemExit("CellTech-Setup.exe was not created.")

    # Write checksum file alongside Setup EXE
    digest = sha256_file(setup_exe)
    (DIST_DIR / "CellTech-Setup.exe.sha256").write_text(f"{digest}  CellTech-Setup.exe\n", encoding="utf-8")

    print("", flush=True)
    print(f"BUILT: {launcher_exe} ({launcher_exe.stat().st_size / 1048576:.2f} MB)", flush=True)
    print(f"BUILT: {setup_exe} ({setup_exe.stat().st_size / 1048576:.2f} MB)", flush=True)
    print(f"SHA256: {digest}", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
