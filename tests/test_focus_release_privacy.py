"""Offline check of the distribution ZIP, not a general-purpose secret scanner."""
import hashlib
import io
from pathlib import Path, PurePosixPath
import re
import stat
import subprocess
import sys
import unittest
import zipfile

ROOT = Path(__file__).resolve().parents[1]
PREFIX = 'Herdr-Watchdesk/'
MANIFEST = Path(__file__).with_name('release-files.txt')
# A change to media requires a fresh visual, audio and metadata review.
MEDIA = {
    'workflow.gif': '049a9f67e8d7ce7dcef5d8a635d74e75ac59a7e6b3941a14bd6063294633b1fc',
    'demo.gif': 'b777870fc5ecb1ad0920553ca95a213aaf0d10a06843965b4fcf5374d0b0cf34',
    'demo.mp4': '69c12681a6e795c231b71e3663bf3ba22dd68382c619396b6600fec31d089ccd',
    'git-review.png': '6969629184e9175e6fb11c1bf38c9417e879206ba21cfa4acdbd6536db75bbfa',
    'preview.png': 'ce13d6e61e364d7c4cddab9c68b1341198c8f783b114f4ca470e3d17e1d3ce40',
}
RULES = {
    'private key': rb'-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----',
    'provider token': rb'\b(?:gh[pousr]_[\w]{30,}|github_pat_[\w]{30,}|(?:AKIA|ASIA)[A-Z0-9]{16}|(?:sk-|glpat-|xox[baprs]-)[\w-]{20,})',
    'embedded credentials': rb'://[^\s/:@]+:[^\s/@]+@',
    'credential assignment': rb'''(?i)\b(?:api[_-]?key|password|passwd|client[_-]?secret|access[_-]?token)["']?\s*[:=]\s*["'][^\s"']{6,}''',
    'machine path': rb'(?i)(?:/var/folders/|/private/tmp/|~/Documents/|/Users/|/home/|[a-z]:\\\\+Users\\\\+)',
    'email address': rb'(?i)\b[\w.%+-]+@(?!example\.invalid(?![\w.-]))[\w.-]+\.[a-z]{2,}\b',
}


FIXTURES = {
    'tests/focus-dialogs.test.mjs': (b'/home/clientA', b'/home/clientB'),
    'tests/focus-projects.test.mjs': (b'C:/Users/Work Items/',),
    'tests/focus-perf.test.mjs': (b'/Users/me/', rb'C:\\Users\\' + '😀'.encode()),
}


def check_archive(source, expected):
    """Read only; never extract entries or include matched content in errors."""
    # All approved names are printable ASCII. Reject lookalikes and case aliases.
    if len({p.lower() for p in expected}) != len(expected) or not all(p.isascii() and p.isprintable() for p in expected):
        raise ValueError('Invalid or colliding release names')
    directories = {PREFIX}
    for name in expected:
        directories.update(PREFIX + str(p) + '/' for p in PurePosixPath(name).parents if p != PurePosixPath('.'))
    seen = set()
    with zipfile.ZipFile(source) as archive:
        if archive.comment and not re.fullmatch(rb'(?:[a-f0-9]{40}|[a-f0-9]{64})', archive.comment):
            raise ValueError('Unexpected archive comment')
        for entry in archive.infolist():
            if entry.comment or (entry.extra and not re.fullmatch(rb'UT\x05\x00\x01.{4}', entry.extra, re.S)):
                raise ValueError('Unexpected archive metadata')
            if entry.file_size > 16 * 1024 * 1024 or entry.file_size > 200 * max(1, entry.compress_size):
                raise ValueError('Unexpected archive entry size')
            path = entry.filename
            if path in seen or path != entry.orig_filename:
                raise ValueError('Duplicate or truncated archive path')
            seen.add(path)
            mode = entry.external_attr >> 16
            if stat.S_IFMT(mode) not in (0, stat.S_IFDIR if entry.is_dir() else stat.S_IFREG) or mode & 0o7000:
                raise ValueError('Unsupported archive entry type or permissions')
            if entry.is_dir() and path in directories and not entry.file_size:
                continue
            name = path.removeprefix(PREFIX)
            if not path.startswith(PREFIX) or name not in expected or '..' in PurePosixPath(name).parts or '\\' in name or name.startswith('/'):
                raise ValueError('Unexpected archive path; review the release manifest')
            data = archive.read(entry)
            if name in MEDIA:
                if hashlib.sha256(data).hexdigest() != MEDIA[name]:
                    raise ValueError(f'Media changed: review {name} separately')
                continue
            data.decode('utf-8')
            for example in FIXTURES.get(name, ()):
                data = data.replace(example, b'fixture')
            for category, pattern in RULES.items():
                if re.search(pattern, data):
                    raise ValueError(f'{category} in {name}')
        if any(PREFIX + name not in seen for name in expected):
            raise ValueError('Missing release file')


class ReleasePrivacy(unittest.TestCase):
    def test_archive_rejects_unexpected_files_links_and_private_content(self):
        def bundle(name, data=b'public', mode=0):
            stream = io.BytesIO()
            with zipfile.ZipFile(stream, 'w') as archive:
                info = zipfile.ZipInfo(PREFIX + name)
                info.external_attr = mode << 16
                archive.writestr(info, data)
            return stream

        check_archive(bundle('guide'), {'guide'})
        for name in ('../guide', '.env', 'store.json', 'history.jsonl', 'cache/run.json'):
            with self.assertRaises(ValueError):
                check_archive(bundle(name), {'guide'})
        with self.assertRaises(ValueError):
            check_archive(bundle('guide', mode=stat.S_IFLNK), {'guide'})
        with self.assertRaisesRegex(ValueError, 'Media changed'):
            check_archive(bundle('preview.png', b'changed'), {'preview.png'})
        with self.assertRaisesRegex(ValueError, 'colliding'):
            check_archive(bundle('guide'), {'guide', 'GUIDE'})
        for value in (b'ghp_' + b'x' * 36, b'/Users' + b'/someone/project', b'user@' + b'private.example',
                      b'api_key = ' + b'"fixture-value"'):
            with self.assertRaises(ValueError) as result:
                check_archive(bundle('guide', value), {'guide'})
            self.assertNotIn(value.decode(), str(result.exception))

    @unittest.skipUnless((ROOT / '.git').exists(), 'Requires the Git checkout')
    def test_tracked_release_inventory(self):
        tracked = subprocess.check_output(['git', 'ls-files', '-z'], cwd=ROOT)
        attrs = subprocess.check_output(['git', 'check-attr', '--stdin', '-z', 'export-ignore'], cwd=ROOT, input=tracked)
        fields = attrs.decode().split('\0')[:-1]
        shipped = {path for path, value in zip(fields[::3], fields[2::3]) if value != 'set'}
        expected = set(MANIFEST.read_text().splitlines())
        self.assertTrue(shipped == expected, 'Review the release manifest against tracked files')
        # Export exclusions are still public on GitHub. Allow only reviewed extras.
        gallery = {'sidebar/' + name for name in expected if name.startswith('mods/herdr-watchdesk/')}
        extras = {'.gitignore', '.gitattributes', 'tests/release-files.txt', 'tests/test_focus_release_privacy.py',
                  'sidebar/README.md', 'sidebar/RECIPE.md', 'sidebar/preview.png'}
        self.assertEqual(set(fields[::3]), expected | extras | gallery)
        for name in gallery:
            self.assertFalse((ROOT / name).is_symlink())
            self.assertEqual((ROOT / name).read_bytes(), (ROOT / name.removeprefix('sidebar/')).read_bytes(), name)
        self.assertEqual(hashlib.sha256((ROOT / 'sidebar/preview.png').read_bytes()).hexdigest(),
                         '143489be23ead20a0f42c30ce42c8bc862b556659d8d23c1677f623316d225c7')
        # Exercise the text and media checks before commit as well as on the final ZIP.
        stream = io.BytesIO()
        with zipfile.ZipFile(stream, 'w') as archive:
            for name in expected:
                path = ROOT / name
                self.assertTrue(path.resolve() == path and path.is_file(), 'Expected a regular release file')
                archive.write(path, PREFIX + name)
        check_archive(stream, expected)


if __name__ == '__main__':
    if len(sys.argv) == 3 and sys.argv[1] == '--zip':
        candidate = Path(sys.argv[2])
        reference = subprocess.check_output(['git', 'archive', '--format=zip', '--prefix=' + PREFIX, 'HEAD'], cwd=ROOT)
        if candidate.stat().st_size != len(reference) or candidate.read_bytes() != reference:
            raise SystemExit('ZIP differs from the local git archive of HEAD. Check the build and Git version.')
        check_archive(io.BytesIO(reference), set(MANIFEST.read_text().splitlines()))
        print('ZIP matches HEAD. Release inventory, media hashes and text checks passed. Review media separately.')
    else:
        unittest.main()
