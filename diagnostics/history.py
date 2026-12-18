"""Local read-only AGY token counters. No prompts, tools or message text are emitted."""
import json
import math
import re
import sqlite3
import struct
import sys
from collections import Counter
from contextlib import closing
from pathlib import Path
from urllib.parse import unquote, urlsplit

LIMIT = 32 * 1024 * 1024
KEYS = {2: 'input', 3: 'output', 9: 'thinking', 5: 'cacheRead', 4: 'cacheWrite'}


def varint(data, pos):
    value = 0
    for shift in range(0, 70, 7):
        if pos >= len(data):
            raise ValueError
        byte = data[pos]
        pos += 1
        value |= (byte & 127) << shift
        if byte < 128 and value < 1 << 64:
            return value, pos
    raise ValueError


def fields(data, wanted, repeated=()):
    """Skip unneeded protobuf fields by length, never recursively search message text."""
    out = {}
    pos = 0
    while pos < len(data):
        tag, pos = varint(data, pos)
        key, wire = divmod(tag, 8)
        if not 0 < key < 1 << 29:
            raise ValueError
        if wire == 0:
            value, pos = varint(data, pos)
        else:
            if wire == 2:
                size, pos = varint(data, pos)
            elif wire in (1, 5):
                size = 8 if wire == 1 else 4
            else:
                raise ValueError
            if pos + size > len(data):
                raise ValueError
            value = data[pos:pos+size]
            pos += size
        if key in wanted:
            if wire != wanted[key] or (key in out and key not in repeated):
                raise ValueError
            if key in repeated:
                out.setdefault(key, []).append(value)
            else:
                out[key] = value
    return out


def decode(blob, generation):
    data = memoryview(blob)
    temperature = None
    if generation:
        # CortexStepGeneratorMetadata.chat_model -> ChatModelMetadata.usage
        chat = fields(fields(data, {1: 2}).get(1, b''), {4: 2, 15: 2})
        usage = chat.get(4)
        if 15 in chat:
            try:
                raw = fields(chat[15], {5: 1}).get(5)
                if raw is not None:
                    t = struct.unpack('<d', raw)[0]
                    if math.isfinite(t) and 0 <= t <= 10:
                        temperature = t
            except ValueError:
                pass
    else:
        usage = fields(data, {9: 2}).get(9)
    if usage is None:
        return {}, temperature
    counters = fields(usage, {k: 0 for k in KEYS})
    if any(v > 2**53-1 for v in counters.values()):
        raise ValueError
    return {KEYS[k]: v for k, v in counters.items()}, temperature


def scan(db, generation):
    table, col = ('gen_metadata', 'data') if generation else ('steps', 'metadata')
    condition = '' if generation else ' WHERE step_type=15'
    if not db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (table,)).fetchone():
        return None
    seen, sums, temps = Counter(), Counter(), Counter()
    rows = invalid = covered = 0
    query = f'SELECT CASE WHEN length({col}) <= {LIMIT} THEN {col} END FROM {table}' + condition
    for (blob,) in db.execute(query):
        rows += 1
        try:
            values, temp = decode(blob, generation)
        except (TypeError, ValueError):
            invalid += 1
            continue
        if temp is not None:
            temps[temp] += 1
        if 'input' not in values or 'output' not in values:
            continue
        covered += 1
        seen.update(values.keys())
        sums.update(values)
    result = dict(rows=rows, covered=covered, invalid=invalid,
                  status='unknown' if not covered else 'complete' if covered == rows else 'partial',
                  observedTokens=sums['input'] + sums['output'] if covered else None,
                  counters={k: sums.get(k) for k in KEYS.values()}, reportedRows=dict(seen))
    if generation:
        result['configuredTemperatureRows'] = dict(temps) or None
    return result


def workspace(db):
    # CortexTrajectoryMetadata.workspace_uris, then legacy workspaces.
    found = db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='trajectory_metadata_blob'").fetchone()
    if not found:
        return None
    roots = set()
    for (blob,) in db.execute('SELECT CASE WHEN length(data)<=? THEN data END FROM trajectory_metadata_blob', (LIMIT,)):
        meta = fields(memoryview(blob), {1: 2, 7: 2}, (1, 7))
        uris = list(meta.get(7, []))
        for entry in meta.get(1, []):
            old = fields(entry, {1: 2, 2: 2})
            uris.append(old.get(1) or old.get(2))
        for raw in uris:
            if not raw:
                return None
            value = bytes(raw).decode()
            if value.startswith('file:'):
                parsed = urlsplit(value)
                if parsed.netloc not in ('', 'localhost') or parsed.query or parsed.fragment:
                    return None
                value = unquote(parsed.path, errors='strict')
            path = Path(value)
            if not path.is_absolute() or '..' in path.parts or chr(0) in value:
                return None
            roots.add(path)
    return roots.pop() if len(roots) == 1 else None


def projects(paths, target):
    groups = {}
    skipped = 0
    for path in paths:
        try:
            with closing(sqlite3.connect(path.as_uri() + '?mode=ro', uri=True, timeout=2)) as db:
                db.execute('PRAGMA query_only=ON')
                db.execute('PRAGMA trusted_schema=OFF')
                root = workspace(db)
            if root is None or root in (Path.home(), Path('/')):
                skipped += 1
                continue
            if target and root != target:
                continue
            data = report(path)
        except (OSError, sqlite3.Error, ValueError, TypeError):
            skipped += 1
            continue
        group = groups.setdefault(root, dict(project=root.name, sessions=[], counted=0,
                                              recordedTokens=None, generations=0))
        total = data['sessionTokens']
        group['sessions'].append(dict(id=path.stem[:8], tokens=total))
        if total is not None:
            group['counted'] += 1
            group['recordedTokens'] = (group['recordedTokens'] or 0) + total
            source = data['generations']
            if not source or source['status'] != 'complete':
                source = data['responseSteps']
            group['generations'] += source['rows']
    print(json.dumps(dict(projects=sorted(groups.values(), key=lambda g: -(g['recordedTokens'] or 0)),
                          unassignedOrUnreadable=skipped), separators=(',', ':')))


def activity(db):
    columns = {c[1] for c in db.execute('PRAGMA table_info(steps)')}
    if not {'step_type', 'status', 'metadata', 'step_payload'} <= columns:
        return None
    decoded = calls = tool_rows = suggestions = excerpts = 0
    query = """SELECT step_type,status,CASE WHEN length(metadata)<=? THEN metadata END,
               CASE WHEN step_type=101 AND length(step_payload)<=? THEN step_payload END
               FROM steps WHERE step_type IN (101,132)"""
    for kind, status, meta, payload in db.execute(query, (LIMIT, LIMIT)):
        if kind == 101:
            suggestions += int(b'use agy-core agy_' in (payload or b''))
            excerpts += int(b'AGY-Core JSON is partial' in (payload or b''))
            continue
        tool_rows += 1
        try:
            step = fields(memoryview(meta), {4: 2, 29: 2})
            call = fields(step.get(29) or step.get(4) or b'', {2: 2, 3: 2})
            name = bytes(call.get(2, b''))
            if not name:
                continue
            decoded += 1
            if name == b'call_mcp_tool' and status == 3:
                args = json.loads(bytes(call.get(3, b'')))
                if isinstance(args, dict) and args.get('ServerName') == 'agy-core':
                    calls += 1
        except (ValueError, TypeError, RecursionError):
            continue
    return dict(toolRows=tool_rows, decodedToolNames=decoded, completedCoreCalls=calls if decoded else None,
                suggestionMarkers=suggestions, prefetchMarkers=excerpts)


def report(path):
    with closing(sqlite3.connect(path.as_uri() + '?mode=ro', uri=True, timeout=2)) as db:
        db.execute('PRAGMA query_only=ON')
        db.execute('PRAGMA trusted_schema=OFF')
        db.execute('BEGIN')
        gen, steps = scan(db, True), scan(db, False)
        usage = activity(db)
    complete = [x for x in (gen, steps) if x and x['status'] == 'complete']
    match = None
    if len(complete) == 2:
        match = all(gen['counters'][k] == steps['counters'][k] for k in ('input', 'output'))
    return dict(generations=gen, responseSteps=steps, totalsAgree=match, activity=usage,
                sessionTokens=complete[0]['observedTokens'] if complete and match is not False else None)


def main(arg):
    root = Path.home() / '.gemini/antigravity-cli/conversations'
    grouped = arg == '--projects' or arg.startswith('--project=')
    target = None
    if arg.startswith('--project='):
        value = arg.split('=', 1)[1]
        if not value or '..' in Path(value).parts:
            sys.exit('Specify a workspace relative to home or an absolute path.')
        target = Path.home() / value
    if grouped:
        arg = '--all'
    if arg and arg != '--all' and not re.fullmatch('[0-9a-fA-F-]{8,36}', arg):
        sys.exit('Use history, history --all or at least eight characters of a session ID.')
    paths = [p for p in root.glob('*.db') if not p.is_symlink() and p.is_file()
             and re.fullmatch(r'[a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}', p.stem)
             and (arg in ('', '--all') or p.stem.lower().startswith(arg.lower()))]
    if not paths or (arg not in ('', '--all') and len(paths) != 1):
        sys.exit('Missing or ambiguous AGY session. Run history --all to list available IDs.')
    paths.sort(key=lambda p: p.stat().st_mtime, reverse=True)
    if grouped:
        return projects(paths, target)
    for path in paths if arg else paths[:1]:
        try:
            data = report(path)
        except (OSError, sqlite3.Error):
            data = dict(sessionTokens=None, error='unreadable or incompatible database')
        print(json.dumps(dict(session=path.stem, **data), separators=(',', ':')))


if __name__ == '__main__':
    main(sys.argv[1] if len(sys.argv) > 1 else '')
