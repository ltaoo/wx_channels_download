import importlib.util
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('backfill_covers', Path(__file__).with_name('backfill-covers.py'))
backfill = importlib.util.module_from_spec(spec)
spec.loader.exec_module(backfill)


class BackfillCoverTest(unittest.TestCase):
    def test_install_uses_api_and_preserves_a_colliding_file(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root/'downloaded.jpg'
            source.write_bytes(b'\xff\xd8\xff' + bytes(50))
            plan = dict(id=42, stem='title', directory=str(root), urls=['https://example.com/cover.jpg'],
                        old_cover='https://example.com/cover.jpg')
            target = root/'title_cover.jpg'
            log = io.StringIO()
            def mount(server, route, body):
                self.assertEqual(route, '/api/v1/download_task/attach_file')
                self.assertEqual(body['task_id'], 42)
                self.assertEqual(body['role'], 'cover')
                self.assertEqual(body['file_path'], str(target))
                self.assertEqual(body['expected_cover_url'], plan['old_cover'])
                self.assertEqual(target.read_bytes(), source.read_bytes())
                return dict(task_id=42, resource_id=9, file_path=str(target), file_url='/api/file?path=cover')
            with patch.object(backfill,'api_json',side_effect=mount) as request:
                backfill.install('http://server',plan,source,log)
                self.assertEqual(json.loads(log.getvalue())['resource_id'], 9)
                self.assertEqual(request.call_count, 1)
                target.write_bytes(b'different existing file')
                original_target = target
                target = root/'covers'/'42'/'title_cover.jpg'
                backfill.install('http://server',plan,source,log)
                self.assertEqual(original_target.read_bytes(),b'different existing file')
                self.assertEqual(target.read_bytes(),source.read_bytes())
                target.write_bytes(b'conflicting file in task directory')
                with self.assertRaises(ValueError):
                    backfill.install('http://server',plan,source,log)
                self.assertEqual(target.read_bytes(), b'conflicting file in task directory')
                self.assertEqual(request.call_count, 2)

    def test_prepare_skips_valid_local_cover(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            cover = root/'cover.jpg'
            cover.write_bytes(b'\xff\xd8\xff' + bytes(50))
            task = dict(id=1, platform_id='test', name='title',
                        cover_url='/api/file?'+backfill.urllib.parse.urlencode({'path':str(cover)}),
                        files=[dict(download_dir=str(root), name=cover.name)])
            (root/'snapshot.json').write_text(json.dumps([task]))
            backfill.prepare(root)
            self.assertEqual(json.loads((root/'plan.json').read_text()), [])
            self.assertEqual(json.loads((root/'skipped.json').read_text())[0]['id'], 1)

    def test_api_timeout_is_reported_as_attachment_failure(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            cover = root/'cover.jpg'
            cover.write_bytes(b'\xff\xd8\xff' + bytes(50))
            plan = dict(id=1,platform_id='test',old_cover='https://example.com/cover.jpg',
                        urls=['https://example.com/cover.jpg'],existing_path=str(cover))
            (root/'plan.json').write_text(json.dumps([plan]))
            (root/'server.json').write_text(json.dumps('http://127.0.0.1:2022'))
            with patch.object(backfill,'api_json',side_effect=TimeoutError('API timed out')):
                backfill.run_remote(root)
            failure = json.loads((root/'failures.json').read_text())[0]
            self.assertEqual(failure['stage'],'attach')
            self.assertEqual((root/'completed.jsonl').read_text(),'')
            self.assertTrue(cover.is_file())

    def test_non_image_download_does_not_create_a_file(self):
        class Response:
            def __enter__(self): return self
            def __exit__(self, *args): pass
            def read(self, count): return b'<html>Access denied</html>'
        with tempfile.TemporaryDirectory() as directory, patch.object(backfill.urllib.request,'urlopen',return_value=Response()):
            result = backfill.download(dict(id=1,urls=['https://example.com/cover.jpg'],platform_id='test'),Path(directory),1)
            self.assertIn('error',result)
            self.assertEqual(list(Path(directory).iterdir()),[])

    def test_local_fallback_keeps_success_and_removes_nas_error(self):
        class Response:
            def __enter__(self): return self
            def __exit__(self, *args): pass
            def read(self, count): return b'\xff\xd8\xff' + bytes(50)
        with tempfile.TemporaryDirectory() as directory, patch.object(backfill.urllib.request,'urlopen',return_value=Response()):
            run_dir = Path(directory)
            (run_dir/'failures.json').write_text(json.dumps([dict(id=1,urls=['https://example.com/cover.jpg'],platform_id='test',error='NAS timed out')]))
            backfill.run_local(run_dir)
            result = json.loads((run_dir/'incoming'/'local_results.json').read_text())[0]
            self.assertNotIn('error',result)
            self.assertEqual((run_dir/'incoming'/result['downloaded_file']).stat().st_size,53)
            self.assertEqual(json.loads((run_dir/'local_failures.json').read_text()),[])


if __name__ == '__main__':
    unittest.main()
