"""Runs the programs that the built-in shell cannot run itself: python3, and small forms of sqlite3, tar, zip and unzip."""
import _newharness, atexit, builtins, importlib, importlib.machinery, io, os, runpy, sys, traceback, types

HERE = __file__ = "<built-in shell>"
PATH = list(sys.path)
#: Names under which a package is imported, where that is not its own name.
IMPORTS = {"PIL": "pillow", "docx": "python-docx", "pptx": "python-pptx", "dateutil": "python-dateutil", "mpl_toolkits": "matplotlib", "pylab": "matplotlib"}


class Packages:
    """Brings a package when it is first imported, with all it needs."""

    def __init__(self, needs):
        self.needs, self.here = needs, set()

    def bring(self, name):
        if name in self.here:
            return
        self.here.add(name)
        for needed in self.needs[name]:
            self.bring(needed)
        _newharness.unpack(name)

    def find_spec(self, name, path=None, target=None):
        package = IMPORTS.get(name, name.lower().replace("_", "-"))
        if path is not None or package not in self.needs or package in self.here:
            return None
        self.bring(package)
        importlib.invalidate_caches()
        return importlib.machinery.PathFinder.find_spec(name)


def leave_at_once(code=0):
    raise SystemExit(code)


def prepare(needs):
    # After Python's own modules and before the folders, so that a file of the person's cannot take the place of a package by accident.
    place = next(at for at, finder in enumerate(sys.meta_path) if finder is importlib.machinery.PathFinder)
    sys.meta_path.insert(place, Packages(needs))
    sys.dont_write_bytecode = True
    os._exit = leave_at_once


def forget(folders):
    """Nothing of the program before is left but the packages it has loaded."""
    for name, module in list(sys.modules.items()):
        file = getattr(module, "__file__", None) or next(iter(getattr(module, "__path__", None) or []), "")
        if any(str(file).startswith(f"{folder}/") for folder in folders):
            del sys.modules[name]
    sys.path_importer_cache.clear()
    importlib.invalidate_caches()
    if "logging" in sys.modules:
        root = sys.modules["logging"].root
        root.handlers.clear()
        root.setLevel("WARNING")
    if "warnings" in sys.modules:
        sys.modules["warnings"].resetwarnings()
        for kind in (DeprecationWarning, PendingDeprecationWarning, ImportWarning, ResourceWarning):
            sys.modules["warnings"].simplefilter("ignore", kind)
    if "matplotlib" in sys.modules:
        sys.modules["matplotlib"].rcdefaults()
        if "matplotlib.pyplot" in sys.modules:
            sys.modules["matplotlib.pyplot"].close("all")


def explain(error):
    if isinstance(error, ModuleNotFoundError) and error.name and not error.name.startswith("_"):
        error.msg = f"No module named {error.name!r}. Nothing can be installed here and there is no network."
    at = error.__traceback__
    # What stands before the person's own lines is ours.
    while at and (at.tb_frame.f_code.co_filename == HERE or at.tb_frame.f_code.co_filename.startswith("<frozen runpy")):
        at = at.tb_next
    traceback.print_exception(type(error), error, at)


class Wrong(Exception):
    """A mistake in how a program was called."""


def run_python(args):
    flags = {"u", "B", "I", "E", "s", "S", "O", "OO", "q", "b", "P"}
    while args and args[0].startswith("-") and args[0] != "-":
        option = args.pop(0)
        if option in ("-V", "--version"):
            print("Python", sys.version.split()[0])
            return
        if option in ("-W", "-X"):
            args.pop(0)
        elif option[:2] in ("-c", "-m"):
            what = option[2:] or (args.pop(0) if args else None)
            if what is None:
                raise Wrong(f"Argument expected for the {option} option")
            sys.path.insert(0, "")
            if option[:2] == "-m":
                sys.argv = ["-m", *args]
                if what.partition(".")[0] in ("pip", "venv", "ensurepip"):
                    raise ModuleNotFoundError(name=what)
                runpy.run_module(what, run_name="__main__", alter_sys=True)
            else:
                sys.argv = ["-c", *args]
                script(what, "<string>")
            return
        elif option[1:] not in flags and option[1:2] not in ("W", "X"):
            raise Wrong(f"unknown option {option}")
    file = args[0] if args else "-"
    sys.argv = args or [""]
    if file == "-":
        sys.path.insert(0, "")
        script(sys.stdin.buffer.read(), "<stdin>")
        return
    if os.path.isdir(file) or file.endswith((".zip", ".pyz")):
        runpy.run_path(file, run_name="__main__")
        return
    try:
        with open(file, "rb") as opened:
            text = opened.read()
    except OSError as error:
        raise Wrong(f"can't open file '{file}': [Errno {error.errno}] {error.strerror}", 2) from None
    sys.path.insert(0, os.path.dirname(os.path.realpath(file)))
    script(text, file)


def script(text, name):
    main = sys.modules["__main__"] = types.ModuleType("__main__")
    main.__builtins__ = builtins
    if not name.startswith("<"):
        main.__file__ = os.path.abspath(name)
    exec(compile(text, name, "exec", dont_inherit=True), main.__dict__)


def run_sqlite3(args):
    import csv, json, sqlite3
    look = {"mode": "list", "header": False, "separator": "|"}
    while args and args[0].startswith("-"):
        option = args.pop(0).lstrip("-")
        if option in ("csv", "json", "list", "line", "column", "table", "markdown", "box"):
            look["mode"] = option
        elif option in ("header", "headers"):
            look["header"] = True
        elif option == "separator" and args:
            look["separator"] = args.pop(0)
        elif option == "version":
            print(sqlite3.sqlite_version)
            return
        elif option not in ("batch", "bail", "readonly", "noheader"):
            raise Wrong(f"unknown option: -{option}. Known are -header, -csv, -json, -line, -markdown and -separator.")
    file = args.pop(0) if args else ":memory:"
    link = sqlite3.connect(file, isolation_level=None)

    def show(cursor):
        if cursor.description is None:
            return
        names, rows, mode = [each[0] for each in cursor.description], cursor.fetchall(), look["mode"]
        shown = lambda value: "" if value is None else value.decode("utf-8", "replace") if isinstance(value, bytes) else str(value)
        if mode == "json":
            if rows:
                print(json.dumps([dict(zip(names, [shown(value) if isinstance(value, bytes) else value for value in row])) for row in rows], ensure_ascii=False))
        elif mode == "csv":
            writer = csv.writer(sys.stdout, lineterminator="\n")
            writer.writerows(([names] if look["header"] else []) + [[shown(value) for value in row] for row in rows])
        elif mode == "line":
            for row in rows:
                print(*(f"{name} = {shown(value)}" for name, value in zip(names, row)), "", sep="\n")
        elif mode in ("column", "table", "markdown", "box"):
            print(*("| " + " | ".join(map(shown, row)) + " |" for row in [names, ["---"] * len(names), *rows] if rows), sep="\n")
        else:
            for row in ([names] if look["header"] else []) + rows:
                print(look["separator"].join(map(shown, row)))

    def dot(line):
        name, *rest = line.split()
        if name == ".tables":
            print(*(row[0] for row in link.execute("SELECT name FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%' ORDER BY name")), sep="\n")
        elif name == ".schema":
            print(*(f"{row[0]};" for row in link.execute("SELECT sql FROM sqlite_master WHERE sql IS NOT NULL AND (?1 IS NULL OR tbl_name = ?1)", [rest[0] if rest else None])), sep="\n")
        elif name in (".headers", ".header"):
            look["header"] = rest[:1] == ["on"]
        elif name == ".mode" and rest:
            look["mode"] = rest[0]
        elif name == ".dump":
            print(*link.iterdump(), sep="\n")
        elif name not in (".quit", ".exit"):
            raise Wrong(f"{name} is not known here. Known are .tables, .schema, .headers, .mode and .dump. For more use python3.")

    waiting = ""
    try:
        for line in (args or [sys.stdin.read()]):
            for part in line.splitlines(keepends=True):
                if not waiting.strip() and part.startswith("."):
                    dot(part)
                    continue
                for piece in part.split(";"):
                    # A semicolon in a text or a trigger does not end a statement, which SQLite itself knows best.
                    waiting += piece
                    if part.endswith(piece) and piece == part.split(";")[-1]:
                        break
                    waiting += ";"
                    if sqlite3.complete_statement(waiting):
                        show(link.execute(waiting))
                        waiting = ""
            if waiting.strip():
                show(link.execute(waiting))
                waiting = ""
    except sqlite3.Error as error:
        raise Wrong(f"Error: {error}") from None
    finally:
        link.close()


def run_tar(args):
    import tarfile
    if args and not args[0].startswith("-"):
        args[0] = "-" + args[0]
    do, file, folder, names, verbose, strip, left_out, packed = None, None, ".", [], False, 0, [], ""
    while args:
        option = args.pop(0)
        name, _, value = option.partition("=")
        if option.startswith("--"):
            if name in ("--exclude", "--strip-components", "--directory", "--file"):
                value = value or (args.pop(0) if args else "")
                if name == "--exclude":
                    left_out.append(value)
                elif name == "--strip-components":
                    strip = int(value)
                elif name == "--directory":
                    folder = value
                else:
                    file = value
            elif name in ("--extract", "--create", "--list"):
                do = {"--extract": "x", "--create": "c", "--list": "l"}[name]
            elif name == "--gzip":
                packed = "gz"
            else:
                raise Wrong(f"unknown option {name}")
        elif option.startswith("-") and option != "-":
            for letter in option[1:]:
                if letter in "xc":
                    do = letter
                elif letter == "t":
                    do = "l"
                elif letter in "zjJ":
                    packed = {"z": "gz", "j": "bz2", "J": "xz"}[letter]
                elif letter == "v":
                    verbose = True
                elif letter in "fC":
                    if not args:
                        raise Wrong(f"option -{letter} needs a value")
                    if letter == "f":
                        file = args.pop(0)
                    else:
                        folder = args.pop(0)
                elif letter not in "pok":
                    raise Wrong(f"unknown option -{letter}")
        else:
            names.append(option)
    if do is None:
        raise Wrong("say one of -x, -c and -t")
    import fnmatch
    out = lambda name: any(fnmatch.fnmatch(name, each) or fnmatch.fnmatch(os.path.basename(name), each) for each in left_out)
    through = file in (None, "-")
    try:
        if do == "c":
            if not names:
                raise Wrong("there is nothing to put into the archive")
            target = {"fileobj": sys.stdout.buffer} if through else {"name": file}
            def take(member):
                if out(member.name) or (not through and os.path.abspath(os.path.join(folder, member.name)) == os.path.abspath(file)):
                    return None
                if verbose:
                    print(member.name, file=sys.stderr if through else sys.stdout)
                return member
            with tarfile.open(**target, mode=f"w{'|' if through else ':'}{packed}") as archive:
                for name in names:
                    archive.add(os.path.join(folder, name), arcname=name, filter=take)
            return
        source = {"fileobj": io.BytesIO(sys.stdin.buffer.read())} if through else {"name": file}
        with tarfile.open(**source, mode="r:*") as archive:
            wanted = lambda name: not out(name) and (not names or any(name == each.rstrip("/") or name.startswith(each.rstrip("/") + "/") for each in names))
            for member in archive:
                if not wanted(member.name):
                    continue
                shown = member.name + ("/" if member.isdir() else "")
                if do == "l" or verbose:
                    print(f"{tarfile.filemode(member.mode)} {member.size:>10} {shown}" if do == "l" and verbose else shown)
                if do == "x":
                    parts = member.name.split("/")[strip:]
                    if parts and "/".join(parts):
                        member.name = "/".join(parts)
                        archive.extract(member, folder, filter="data")
    except (tarfile.TarError, EOFError) as error:
        raise Wrong(str(error), 2) from None


def run_zip(args):
    import zipfile
    options, names = split(args, "rqjXyu0123456789", {"x"})
    if len(names) < 2:
        raise Wrong("say the archive and what goes into it, such as: zip -r out.zip folder")
    file, *names = names
    file = file if os.path.splitext(file)[1] else f"{file}.zip"
    with zipfile.ZipFile(file, "a" if os.path.exists(file) else "w", zipfile.ZIP_DEFLATED) as archive:
        there = set(archive.namelist())

        def add(path):
            name = os.path.basename(path) if "j" in options else os.path.normpath(path).lstrip("/")
            if os.path.abspath(path) == os.path.abspath(file) or name in there:
                return
            if not (os.path.isdir(path) and name in (".", "")):
                archive.write(path, name)
                if "q" not in options:
                    print(f"  adding: {name}")
            if os.path.isdir(path) and "r" in options:
                for each in sorted(os.listdir(path)):
                    add(os.path.join(path, each))

        for name in names:
            if not os.path.lexists(name):
                raise Wrong(f"{name} does not exist", 12)
            add(name)


def split(args, known, valued):
    options, names = {}, []
    while args:
        each = args.pop(0)
        if not each.startswith("-") or each == "-":
            names.append(each)
            continue
        for letter in each[1:]:
            if letter in valued:
                options[letter] = args.pop(0) if args else ""
            elif letter in known:
                options[letter] = True
            else:
                raise Wrong(f"unknown option -{letter}")
    return options, names


def run_unzip(args):
    import fnmatch, zipfile
    options, names = split(args, "loqnpjv", {"d"})
    if not names:
        raise Wrong("say which archive")
    file, *names = names
    file = file if os.path.exists(file) or file.endswith(".zip") else f"{file}.zip"
    try:
        with zipfile.ZipFile(file) as archive:
            chosen = [each for each in archive.infolist() if not names or any(fnmatch.fnmatch(each.filename, name) for name in names)]
            if "l" in options or "v" in options:
                print("  Length      Date    Time    Name")
                for each in chosen:
                    print("{:>9}  {:04}-{:02}-{:02} {:02}:{:02}   {}".format(each.file_size, *each.date_time[:5], each.filename))
                print(f"{sum(each.file_size for each in chosen):>9}                     {len(chosen)} files")
                return
            for each in chosen:
                if "p" in options:
                    sys.stdout.buffer.write(archive.read(each))
                    continue
                if "j" in options:
                    if each.is_dir():
                        continue
                    each.filename = os.path.basename(each.filename)
                target = os.path.join(options.get("d", "."), each.filename)
                if os.path.isfile(target) and "o" not in options:
                    if "n" in options:
                        continue
                    raise Wrong(f"{target} exists already. Use -o to replace files or -n to leave them.")
                archive.extract(each, options.get("d", "."))
                if "q" not in options:
                    print(f"  inflating: {target}" if not each.is_dir() else f"   creating: {target}")
    except (zipfile.BadZipFile, NotImplementedError, RuntimeError) as error:
        raise Wrong(f"{file}: {error}", 9) from None


PROGRAMS = {"python3": run_python, "python": run_python, "sqlite3": run_sqlite3, "tar": run_tar, "zip": run_zip, "unzip": run_unzip}


def run(name, args, folder, environment, folders):
    """Runs one program and gives its exit code."""
    forget(folders)
    os.environ.clear()
    os.environ.update({**environment, "HOME": "/home", "MPLBACKEND": "AGG", "MPLCONFIGDIR": "/home/.matplotlib"})
    sys.path[:] = PATH
    sys.argv = [name]
    sys.stdin = open(0, encoding="utf-8", closefd=False)
    sys.stdout = open(1, "w", encoding="utf-8", errors="replace", closefd=False, buffering=1)
    sys.stderr = open(2, "w", encoding="utf-8", errors="backslashreplace", closefd=False, buffering=1)
    sys.__stdin__, sys.__stdout__, sys.__stderr__ = sys.stdin, sys.stdout, sys.stderr
    sys.excepthook = sys.__excepthook__
    code = 0
    try:
        try:
            os.chdir(folder)
            PROGRAMS[name](list(args))
        finally:
            atexit._run_exitfuncs()
    except SystemExit as leaving:
        code = leaving.code
        if code is None:
            code = 0
        elif not isinstance(code, int):
            print(code, file=sys.stderr)
            code = 1
    except Wrong as wrong:
        print(f"{name}: {wrong.args[0]}", file=sys.stderr)
        code = wrong.args[1] if len(wrong.args) > 1 else 1
    except BaseException as error:
        explain(error)
        code = 1
        del error
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.flush()
        except (OSError, ValueError):
            pass
    sys.modules["__main__"] = types.ModuleType("__main__")
    import gc
    gc.collect()
    return code & 255
