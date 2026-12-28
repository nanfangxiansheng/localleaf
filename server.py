#!/usr/bin/env python3
"""
LocalLeaf — Overleaf-Style Local LaTeX Web Studio (Zero external Python deps).

Features:
  - 3-pane Overleaf visual interface: File Tree + Document Outline | CodeMirror LaTeX Editor | PDF.js Preview
  - One-click compile (Fast pdflatex x2 / Full pdflatex + bibtex + pdflatex x2) with live status & parsed log
  - SyncTeX bidirectional jump between TeX source lines and PDF pages
  - Image & PDF asset preview, Ctrl+S save, Ctrl+Enter compile, draggable split panes

Usage:
  python server.py --dir /path/to/your/latex_project --port 8765
"""

import argparse
import gzip
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import mimetypes
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import threading
import time
from urllib.parse import parse_qs, urlparse

APP_DIR = Path(__file__).resolve().parent
STATIC_DIR = APP_DIR / "static"
VENDOR_DIR = APP_DIR / "vendor"
EXAMPLE_DIR = APP_DIR / "example"

AUX_EXTS = {
    ".aux", ".log", ".out", ".bbl", ".blg", ".toc", ".lof", ".lot",
    ".fls", ".fdb_latexmk", ".synctex.gz", ".nav", ".snm", ".vrb", ".dvi",
}
SKIP_DIRS = {".git", "__pycache__", "node_modules", ".vscode"}
TEXT_EXTS = {
    ".tex", ".bib", ".cls", ".sty", ".bst", ".txt", ".md", ".json",
    ".py", ".sh", ".csv", ".yml", ".yaml", ".log", ".cfg", ".def",
}

COMPILE_LOCK = threading.Lock()
STATE = {
    "project_dir": EXAMPLE_DIR.resolve(),
    "main_tex": "main.tex",
    "synctex_bin": shutil.which("synctex"),
    "pdflatex_bin": shutil.which("pdflatex"),
    "bibtex_bin": shutil.which("bibtex"),
    "last_compile": None,
}


def detect_main_tex(project_dir: Path, preferred: str = "") -> str:
    if preferred and (project_dir / preferred).is_file():
        return preferred
    if (project_dir / "main.tex").is_file():
        return "main.tex"
    tex_files = sorted(project_dir.glob("*.tex"), key=lambda p: p.name.lower())
    for p in tex_files:
        try:
            head = p.read_text(encoding="utf-8", errors="ignore")[:4096]
            if "\\documentclass" in head:
                return p.name
        except OSError:
            continue
    return tex_files[0].name if tex_files else "main.tex"


def safe_resolve(rel_path: str) -> Path:
    root = STATE["project_dir"]
    clean = (rel_path or "").replace("\\", "/").lstrip("/")
    target = (root / clean).resolve()
    if target != root and root not in target.parents:
        raise ValueError("Path escapes project directory")
    return target


def extract_latex_title(tex_path: Path) -> str:
    if not tex_path.is_file():
        return STATE["project_dir"].name
    try:
        txt = tex_path.read_text(encoding="utf-8", errors="ignore")
    except OSError:
        return tex_path.name
    m = re.search(r"\\title\s*(?:\[[^\]]*\])?\s*\{((?:[^{}]|\{[^{}]*\})+)\}", txt, re.S)
    if not m:
        return tex_path.name
    title = m.group(1)
    title = re.sub(r"\\[a-zA-Z]+\s*", " ", title)
    title = re.sub(r"[{}~\\]+", " ", title)
    title = re.sub(r"\s+", " ", title).strip()
    return title or tex_path.name


def is_aux_file(name: str) -> bool:
    low = name.lower()
    if low.endswith(".synctex.gz") or low.endswith(".localleaf.tmp"):
        return True
    return Path(low).suffix in AUX_EXTS


def build_tree(root: Path, rel_base: Path, show_aux: bool = False) -> list:
    items = []
    try:
        entries = sorted(
            root.iterdir(),
            key=lambda p: (not p.is_dir(), p.name.lower()),
        )
    except OSError:
        return items

    for p in entries:
        if p.name.startswith(".") and p.name not in {".latexmkrc"}:
            continue
        if p.is_dir():
            if p.name in SKIP_DIRS:
                continue
            children = build_tree(p, rel_base, show_aux=show_aux)
            items.append({
                "name": p.name,
                "path": p.relative_to(rel_base).as_posix(),
                "type": "dir",
                "children": children,
            })
        else:
            if not show_aux and is_aux_file(p.name):
                continue
            ext = p.suffix.lower()
            items.append({
                "name": p.name,
                "path": p.relative_to(rel_base).as_posix(),
                "type": "file",
                "ext": ext,
                "is_text": ext in TEXT_EXTS,
                "size": p.stat().st_size,
            })
    return items


def parse_latex_log(log_text: str) -> tuple:
    errors = []
    warnings = []
    pages = None
    lines = log_text.splitlines()
    for i, line in enumerate(lines):
        m_out = re.search(r"Output written on .+?\((\d+)\s+pages?", line)
        if m_out:
            pages = int(m_out.group(1))
        if line.startswith("! "):
            err_msg = line[2:].strip()
            err_line = None
            for k in range(i + 1, min(i + 8, len(lines))):
                ml = re.match(r"^l\.(\d+)\s*(.*)$", lines[k])
                if ml:
                    err_line = int(ml.group(1))
                    ctx = ml.group(2).strip()
                    if ctx:
                        err_msg = f"{err_msg}  ({ctx[:80]})"
                    break
            errors.append({"line": err_line, "message": err_msg})
        elif "Overfull \\hbox" in line or "Overfull \\vbox" in line:
            ml = re.search(r"lines?\s+(\d+)", line)
            warnings.append({
                "line": int(ml.group(1)) if ml else None,
                "kind": "layout",
                "message": line.strip(),
            })
        elif "LaTeX Warning:" in line or ("Package " in line and "Warning:" in line):
            ml = re.search(r"input line\s+(\d+)", line)
            warnings.append({
                "line": int(ml.group(1)) if ml else None,
                "kind": "warning",
                "message": line.strip(),
            })
    return errors, warnings, pages


def run_compile(main_tex: str, mode: str = "full") -> dict:
    if not COMPILE_LOCK.acquire(blocking=False):
        return {"ok": False, "busy": True, "message": "已有编译任务正在运行，请稍候"}
    t0 = time.perf_counter()
    try:
        tex_path = safe_resolve(main_tex)
        if not tex_path.is_file():
            return {"ok": False, "message": f"找不到主 TeX 文件：{main_tex}"}
        cwd = tex_path.parent
        tex_name = tex_path.name
        stem = tex_path.stem
        pdf_path = cwd / f"{stem}.pdf"
        log_path = cwd / f"{stem}.log"

        pdflatex = STATE["pdflatex_bin"] or "pdflatex"
        bibtex = STATE["bibtex_bin"] or "bibtex"

        pdf_cmd = [pdflatex, "-synctex=1", "-interaction=nonstopmode", "-file-line-error", tex_name]
        if mode == "fast":
            steps = [pdf_cmd, pdf_cmd]
        else:
            steps = [pdf_cmd, [bibtex, stem], pdf_cmd, pdf_cmd]

        cmd_outputs = []
        last_rc = 0
        for step_idx, cmd in enumerate(steps):
            proc = subprocess.run(
                cmd,
                cwd=str(cwd),
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=120,
            )
            cmd_outputs.append(f"$ {' '.join(cmd)}  [exit {proc.returncode}]\n{proc.stdout}")
            last_rc = proc.returncode
            if cmd[0] == pdflatex and proc.returncode != 0 and step_idx == 0:
                break

        log_text = log_path.read_text(encoding="utf-8", errors="replace") if log_path.is_file() else "\n".join(cmd_outputs)
        errors, warnings, pages = parse_latex_log(log_text)
        elapsed = round(time.perf_counter() - t0, 2)
        ok = (last_rc == 0) and pdf_path.is_file() and len(errors) == 0

        res = {
            "ok": ok,
            "returncode": last_rc,
            "mode": mode,
            "main_tex": tex_path.relative_to(STATE["project_dir"]).as_posix(),
            "pdf_path": pdf_path.relative_to(STATE["project_dir"]).as_posix() if pdf_path.is_file() else None,
            "pdf_mtime": pdf_path.stat().st_mtime if pdf_path.is_file() else None,
            "pages": pages,
            "elapsed_s": elapsed,
            "errors": errors[:50],
            "warnings": warnings[:80],
            "log_tail": "\n".join(log_text.splitlines()[-160:]),
            "cmd_summary": "\n\n".join(cmd_outputs)[-8000:],
            "timestamp": time.strftime("%H:%M:%S"),
        }
        STATE["last_compile"] = res
        return res
    except subprocess.TimeoutExpired:
        return {"ok": False, "message": "编译超时（>120s），请检查是否存在死循环宏或缺失宏包"}
    except Exception as exc:
        return {"ok": False, "message": str(exc)}
    finally:
        COMPILE_LOCK.release()


def _resolve_synctex_input_tag(synctex_gz: Path, tex_path: Path) -> str:
    """Find the exact Input: path string recorded inside .synctex.gz (handles Windows junctions/symlinks)."""
    if not synctex_gz.is_file():
        return str(tex_path)
    want_name = tex_path.name.lower()
    want_resolved = str(tex_path.resolve()).replace("\\", "/").lower()
    best = None
    try:
        with gzip.open(synctex_gz, "rt", encoding="utf-8", errors="ignore") as f:
            for line in f:
                if line.startswith("Input:"):
                    parts = line.strip().split(":", 2)
                    if len(parts) == 3:
                        raw_path = parts[2].strip()
                        norm = raw_path.replace("\\", "/").lower()
                        if norm == want_resolved or norm.endswith("/" + want_name):
                            return raw_path
                        if Path(raw_path).name.lower() == want_name:
                            best = raw_path
                elif line.startswith("{"):
                    break
    except OSError:
        pass
    return best or str(tex_path)


def synctex_forward(rel_file: str, line: int) -> dict:
    synctex = STATE["synctex_bin"]
    if not synctex:
        return {"ok": False, "reason": "synctex CLI not found"}
    tex_path = safe_resolve(rel_file)
    main_path = safe_resolve(STATE["main_tex"])
    pdf_path = main_path.with_suffix(".pdf")
    synctex_gz = main_path.with_suffix(".synctex.gz")
    if not pdf_path.is_file():
        return {"ok": False, "reason": "PDF not found"}
    tag = _resolve_synctex_input_tag(synctex_gz, tex_path)
    try:
        proc = subprocess.run(
            [synctex, "view", "-i", f"{int(line)}:1:{tag}", "-o", pdf_path.name],
            cwd=str(main_path.parent),
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=5,
        )
        m_page = re.search(r"Page:(\d+)", proc.stdout)
        m_x = re.search(r"x:([0-9.]+)", proc.stdout)
        m_y = re.search(r"y:([0-9.]+)", proc.stdout)
        if m_page:
            return {
                "ok": True,
                "page": int(m_page.group(1)),
                "x": float(m_x.group(1)) if m_x else 0.0,
                "y": float(m_y.group(1)) if m_y else 0.0,
            }
        return {"ok": False, "reason": "No SyncTeX match", "raw": proc.stdout[:300]}
    except Exception as exc:
        return {"ok": False, "reason": str(exc)}


def synctex_backward(page: int, x: float, y: float) -> dict:
    synctex = STATE["synctex_bin"]
    if not synctex:
        return {"ok": False, "reason": "synctex CLI not found"}
    main_path = safe_resolve(STATE["main_tex"])
    pdf_path = main_path.with_suffix(".pdf")
    if not pdf_path.is_file():
        return {"ok": False, "reason": "PDF not found"}
    try:
        proc = subprocess.run(
            [synctex, "edit", "-o", f"{int(page)}:{x:.1f}:{y:.1f}:{pdf_path.name}"],
            cwd=str(main_path.parent),
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=5,
        )
        m_inp = re.search(r"Input:(.+)", proc.stdout)
        m_line = re.search(r"Line:(\d+)", proc.stdout)
        if m_inp and m_line:
            raw_inp = Path(m_inp.group(1).strip())
            inp_res = raw_inp.resolve()
            root_res = STATE["project_dir"].resolve()
            if root_res in inp_res.parents or inp_res == root_res:
                rel = inp_res.relative_to(root_res).as_posix()
                return {"ok": True, "file": rel, "line": int(m_line.group(1))}
            candidate = (STATE["project_dir"] / raw_inp.name).resolve()
            if candidate.is_file():
                return {"ok": True, "file": candidate.relative_to(root_res).as_posix(), "line": int(m_line.group(1))}
        return {"ok": False, "reason": "No SyncTeX match"}
    except Exception as exc:
        return {"ok": False, "reason": str(exc)}


class LocalLeafHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        if args and str(args[0]).startswith(("POST /api/compile", "POST /api/save")):
            sys.stdout.write(f"[LocalLeaf] {self.address_string()} - {fmt % args}\n")
            sys.stdout.flush()

    def send_json(self, obj: dict, status: int = 200):
        data = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def send_file(self, path: Path, download: bool = False):
        if not path.is_file():
            self.send_error(HTTPStatus.NOT_FOUND, "File not found")
            return
        ctype, _ = mimetypes.guess_type(str(path))
        if path.suffix.lower() == ".js":
            ctype = "application/javascript; charset=utf-8"
        elif path.suffix.lower() == ".css":
            ctype = "text/css; charset=utf-8"
        elif path.suffix.lower() == ".html":
            ctype = "text/html; charset=utf-8"
        elif not ctype:
            ctype = "application/octet-stream"
        data = path.read_bytes()
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        if download:
            self.send_header("Content-Disposition", f'attachment; filename="{path.name}"')
        self.end_headers()
        self.wfile.write(data)

    def read_json_body(self) -> dict:
        length = int(self.headers.get("Content-Length", "0"))
        raw = self.rfile.read(length) if length > 0 else b"{}"
        return json.loads(raw.decode("utf-8"))

    def do_GET(self):
        parsed = urlparse(self.path)
        path = parsed.path
        qs = parse_qs(parsed.query)

        if path == "/" or path == "/index.html":
            return self.send_file(STATIC_DIR / "index.html")
        if path.startswith("/static/"):
            rel = path[len("/static/"):]
            target = (STATIC_DIR / rel).resolve()
            if STATIC_DIR in target.parents:
                return self.send_file(target)
            return self.send_error(HTTPStatus.FORBIDDEN)
        if path.startswith("/vendor/"):
            rel = path[len("/vendor/"):]
            target = (VENDOR_DIR / rel).resolve()
            if VENDOR_DIR in target.parents:
                return self.send_file(target)
            return self.send_error(HTTPStatus.FORBIDDEN)

        if path == "/api/info":
            main_path = safe_resolve(STATE["main_tex"])
            pdf_path = main_path.with_suffix(".pdf")
            return self.send_json({
                "project_name": STATE["project_dir"].name,
                "project_dir": str(STATE["project_dir"]),
                "main_tex": STATE["main_tex"],
                "title": extract_latex_title(main_path),
                "pdf_path": pdf_path.relative_to(STATE["project_dir"]).as_posix() if pdf_path.is_file() else None,
                "pdf_mtime": pdf_path.stat().st_mtime if pdf_path.is_file() else None,
                "has_pdflatex": bool(STATE["pdflatex_bin"]),
                "has_synctex": bool(STATE["synctex_bin"]),
                "last_compile": STATE["last_compile"],
            })

        if path == "/api/tree":
            show_aux = qs.get("show_aux", ["0"])[0] == "1"
            tree = build_tree(STATE["project_dir"], STATE["project_dir"], show_aux=show_aux)
            return self.send_json({"root": STATE["project_dir"].name, "items": tree})

        if path == "/api/file":
            rel = qs.get("path", [""])[0]
            try:
                target = safe_resolve(rel)
                if not target.is_file():
                    return self.send_json({"error": "File not found"}, 404)
                content = target.read_text(encoding="utf-8", errors="replace")
                return self.send_json({
                    "path": target.relative_to(STATE["project_dir"]).as_posix(),
                    "name": target.name,
                    "content": content,
                    "mtime": target.stat().st_mtime,
                    "size": target.stat().st_size,
                })
            except Exception as exc:
                return self.send_json({"error": str(exc)}, 400)

        if path == "/api/raw":
            rel = qs.get("path", [""])[0]
            download = qs.get("download", ["0"])[0] == "1"
            try:
                target = safe_resolve(rel)
                return self.send_file(target, download=download)
            except Exception as exc:
                return self.send_json({"error": str(exc)}, 400)

        if path == "/api/synctex/forward":
            rel = qs.get("file", [STATE["main_tex"]])[0]
            line = int(qs.get("line", ["1"])[0])
            return self.send_json(synctex_forward(rel, line))

        if path == "/api/synctex/backward":
            page = int(qs.get("page", ["1"])[0])
            x = float(qs.get("x", ["100"])[0])
            y = float(qs.get("y", ["100"])[0])
            return self.send_json(synctex_backward(page, x, y))

        return self.send_error(HTTPStatus.NOT_FOUND)

    def do_POST(self):
        parsed = urlparse(self.path)
        path = parsed.path

        if path == "/api/save":
            try:
                body = self.read_json_body()
                target = safe_resolve(body["path"])
                content = body["content"]
                raw_bytes = content.encode("utf-8")
                tmp = target.with_suffix(target.suffix + ".localleaf.tmp")
                tmp.write_bytes(raw_bytes)
                os.replace(tmp, target)
                title = extract_latex_title(safe_resolve(STATE["main_tex"]))
                return self.send_json({
                    "ok": True,
                    "path": target.relative_to(STATE["project_dir"]).as_posix(),
                    "mtime": target.stat().st_mtime,
                    "size": len(raw_bytes),
                    "title": title,
                })
            except Exception as exc:
                return self.send_json({"ok": False, "error": str(exc)}, 400)

        if path == "/api/create":
            try:
                body = self.read_json_body()
                target = safe_resolve(body["path"])
                kind = body.get("type", "file")
                if target.exists():
                    return self.send_json({"ok": False, "error": "文件或目录已存在"}, 409)
                if kind == "dir":
                    target.mkdir(parents=True, exist_ok=True)
                else:
                    target.parent.mkdir(parents=True, exist_ok=True)
                    target.write_text("", encoding="utf-8")
                return self.send_json({"ok": True, "path": target.relative_to(STATE["project_dir"]).as_posix()})
            except Exception as exc:
                return self.send_json({"ok": False, "error": str(exc)}, 400)

        if path == "/api/compile":
            try:
                body = self.read_json_body()
                main_tex = body.get("main_tex") or STATE["main_tex"]
                mode = body.get("mode", "full")
                if body.get("save_path") and body.get("save_content") is not None:
                    target = safe_resolve(body["save_path"])
                    tmp = target.with_suffix(target.suffix + ".localleaf.tmp")
                    tmp.write_bytes(body["save_content"].encode("utf-8"))
                    os.replace(tmp, target)
                STATE["main_tex"] = main_tex
                result = run_compile(main_tex, mode=mode)
                return self.send_json(result, 200 if not result.get("busy") else 409)
            except Exception as exc:
                return self.send_json({"ok": False, "message": str(exc)}, 500)

        return self.send_error(HTTPStatus.NOT_FOUND)


def resolve_default_dir(cli_dir: str) -> Path:
    if cli_dir:
        return Path(cli_dir).resolve()
    cwd = Path.cwd().resolve()
    if any(cwd.glob("*.tex")):
        return cwd
    return EXAMPLE_DIR.resolve()


def main():
    parser = argparse.ArgumentParser(description="LocalLeaf — Overleaf-style local LaTeX Web Studio")
    parser.add_argument("--dir", default="", help="LaTeX project directory (default: cwd if it has .tex, else ./example)")
    parser.add_argument("--main", default="", help="Main TeX filename relative to --dir (default: auto-detect)")
    parser.add_argument("--host", default="127.0.0.1", help="Bind host (default 127.0.0.1)")
    parser.add_argument("--port", type=int, default=8765, help="Bind port (default 8765)")
    args = parser.parse_args()

    proj = resolve_default_dir(args.dir)
    if not proj.is_dir():
        raise SystemExit(f"Project directory not found: {proj}")
    main_tex = detect_main_tex(proj, args.main)
    STATE["project_dir"] = proj
    STATE["main_tex"] = main_tex

    server = ThreadingHTTPServer((args.host, args.port), LocalLeafHandler)
    print(f"LocalLeaf running at http://{args.host}:{args.port}/")
    print(f"  Project : {proj}")
    print(f"  Main TeX: {main_tex}")
    print(f"  pdflatex: {STATE['pdflatex_bin'] or 'NOT FOUND'}")
    print(f"  synctex : {STATE['synctex_bin'] or 'NOT FOUND'}")
    sys.stdout.flush()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
