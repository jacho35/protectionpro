"""Server side of the module map: imports, API routes, database tables and tests, read from the source with `ast`.
Usage: python3 extract.py <repo> > server.json   (standard library only; build.mjs runs it)"""
import ast
import json
import sys
from pathlib import Path

ROOT = Path(sys.argv[1]).resolve()
B = ROOT / "backend"
mods = {}
for p in sorted(B.rglob("*.py")):
    rel = p.relative_to(ROOT).as_posix()
    if "__pycache__" in rel:
        continue
    mods[rel] = p


def to_file(parts):
    base = "/".join(parts)
    for c in (base + ".py", base + "/__init__.py"):
        if c in mods:
            return c
    return None


def targets(node, rel):
    """(file, name) pairs one import statement reaches inside the backend."""
    here = rel.split("/")[:-1]
    if isinstance(node, ast.Import):
        return [(to_file(a.name.split(".")), (a.asname or a.name).split(".")[0], None) for a in node.names]
    base = (here[:len(here) - (node.level - 1)] if node.level else []) + (node.module.split(".") if node.module else [])
    out = []
    for a in node.names:
        sub = to_file(base + [a.name])
        out.append((sub, a.asname or a.name, None) if sub else (to_file(base), a.asname or a.name, a.name))
    return out


def literal(n):
    return n.value if isinstance(n, ast.Constant) and isinstance(n.value, str) else None


trees = {rel: ast.parse(p.read_text(encoding="utf-8")) for rel, p in mods.items()}
tables = {}
for n in trees["backend/models/database.py"].body:
    if isinstance(n, ast.ClassDef):
        t = [literal(s.value) for s in n.body if isinstance(s, ast.Assign) and getattr(s.targets[0], "id", "") == "__tablename__"]
        if t:
            tables[n.name] = {"table": t[0], "doc": (ast.get_docstring(n) or "").split("\n\n")[0].replace("\n", " "),
                              "columns": [s.targets[0].id for s in n.body if isinstance(s, ast.Assign) and isinstance(s.value, ast.Call)
                                          and getattr(s.value.func, "id", "") == "Column"], "users": {}}

files, routes = [], []
for rel, tree in trees.items():
    imports, prefixes = {}, {}
    names = {}                                  # local name -> (file, original name)
    top = set(map(id, tree.body))
    for n in ast.walk(tree):
        if isinstance(n, (ast.Import, ast.ImportFrom)):
            for f, local, orig in targets(n, rel):
                if not f or f == rel:
                    continue
                e = imports.setdefault(f, {"names": set(), "late": True})
                e["names"].add(orig or "(module)")
                e["late"] = e["late"] and id(n) not in top
                names[local] = (f, orig)
    test = "/tests/" in rel
    for n in tree.body:                         # router = APIRouter(prefix="/x")
        if isinstance(n, ast.Assign) and isinstance(n.value, ast.Call) and getattr(n.value.func, "id", "") == "APIRouter":
            prefixes[n.targets[0].id] = next((literal(k.value) for k in n.value.keywords if k.arg == "prefix"), "") or ""
    if rel == "backend/main.py":
        prefixes["app"] = ""                    # @app.get("/api/...")
    local_defs = {n.name: n for n in tree.body if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef))}

    def uses(fn, seen):
        """Backend files a function reaches by name, through helpers in the same file too."""
        out = {}
        own = {}
        for n in ast.walk(fn):
            if isinstance(n, (ast.Import, ast.ImportFrom)):
                own.update({local: (f, orig) for f, local, orig in targets(n, rel) if f})
        for n in ast.walk(fn):
            if isinstance(n, ast.Name) and isinstance(n.ctx, ast.Load):
                hit = own.get(n.id) or names.get(n.id)
                if hit and hit[0]:
                    out.setdefault(hit[0], set()).add(hit[1] or "(module)")
                elif n.id in local_defs and n.id not in seen:
                    seen.add(n.id)
                    for f, s in uses(local_defs[n.id], seen).items():
                        out.setdefault(f, set()).update(s)
        return out

    if not test:
        for fn in local_defs.values():
            for d in fn.decorator_list:
                if isinstance(d, ast.Call) and isinstance(d.func, ast.Attribute) and getattr(d.func.value, "id", "") in prefixes and d.args:
                    path = literal(d.args[0])
                    if path is None:
                        continue
                    routes.append({"method": d.func.attr.upper(), "path": (prefixes[d.func.value.id] + path).removeprefix("/api") if sys.version_info >= (3, 9) else prefixes[d.func.value.id] + path, "file": rel, "fn": fn.name, "line": fn.lineno,
                                   "doc": (ast.get_docstring(fn) or "").split("\n\n")[0].replace("\n", " "),
                                   "uses": {f: sorted(s) for f, s in sorted(uses(fn, {fn.name}).items())}})
        if rel != "backend/models/database.py":
            for n in ast.walk(tree):
                if isinstance(n, ast.Name) and n.id in tables and names.get(n.id, ("",))[0] == "backend/models/database.py":
                    tables[n.id]["users"][rel] = tables[n.id]["users"].get(rel, 0) + 1
    files.append({"file": rel, "doc": ast.get_docstring(tree) or "", "lines": mods[rel].read_text(encoding="utf-8").count("\n") + 1, "test": test,
                  "imports": {f: {"names": sorted(e["names"]), "late": e["late"]} for f, e in sorted(imports.items())}})
json.dump({"files": files, "routes": routes, "tables": tables}, sys.stdout, ensure_ascii=False)
