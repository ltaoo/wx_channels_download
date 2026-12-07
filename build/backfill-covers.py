"""Backfill existing covers, using NAS downloads and a local SSH upload fallback.

Usage: python3 build/backfill-covers.py --server http://100.78.198.69:2022
    --ssh-host ltaoo@100.78.198.69 --ssh-port 2233
    --remote-dir /var/services/homes/ltaoo/Applications/WXChannelsDownload --first
Use --all only after reviewing the first record. Requires the attach_file API;
all record reads and writes use HTTP, never direct database access.
"""
import argparse
import concurrent.futures
import collections
import json
import os
from pathlib import Path
import shutil
import shlex
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.parse
import urllib.request


def image_type(data):
    if data.startswith(b'\xff\xd8\xff'):
        return 'jpg', 'image/jpeg'
    if data.startswith(b'\x89PNG\r\n\x1a\n'):
        return 'png', 'image/png'
    if data.startswith((b'GIF87a', b'GIF89a')):
        return 'gif', 'image/gif'
    if data.startswith(b'RIFF') and data[8:12] == b'WEBP':
        return 'webp', 'image/webp'
    if data[4:8] == b'ftyp' and data[8:12] in (b'avif', b'avis'):
        return 'avif', 'image/avif'
    raise ValueError('response is not a supported image')


def file_type(path):
    with open(path, 'rb') as stream:
        return image_type(stream.read(32))


def download(plan, destination, timeout):
    errors = []
    for url in plan['urls']:
        try:
            headers = {'User-Agent': 'Mozilla/5.0'}
            if plan['platform_id'] == 'weibo':
                headers['Referer'] = 'https://weibo.com/'
            request = urllib.request.Request(url, headers=headers)
            with urllib.request.urlopen(request, timeout=timeout) as response:
                data = response.read(25 * 1024 * 1024 + 1)
            if len(data) > 25 * 1024 * 1024:
                raise ValueError('cover exceeds 25 MiB')
            extension, mime = image_type(data)
            target = destination / ('%s.%s' % (plan['id'], extension))
            temporary = target.with_suffix('.part')
            with open(temporary, 'wb') as stream:
                stream.write(data)
            os.replace(temporary, target)
            return dict(plan, downloaded_file=target.name, mime=mime, source_url=url)
        except Exception as error:
            errors.append('%s: %s' % (type(error).__name__, error))
    return dict(plan, error='; '.join(errors))


def attach(server, plan, path, source_url):
    result = api_json(server, '/api/v1/download_task/attach_file', {
        'task_id': plan['id'], 'file_path': str(path), 'role': 'cover',
        'source_url': source_url, 'expected_cover_url': plan['old_cover'],
    })
    return dict(task_id=result['task_id'], resource_id=result['resource_id'],
                path=result['file_path'], size=path.stat().st_size, cover_url=result['file_url'])


def prepare(run_dir):
    tasks = json.loads((run_dir/'snapshot.json').read_text())
    plans, skipped = [], []
    for task in tasks:
        old_cover = task.get('cover_url') or ''
        urls = list(dict.fromkeys(url for url in (old_cover, task.get('content_cover'))
                                 if url and urllib.parse.urlsplit(url).scheme in ('http', 'https')))
        files = task.get('files') or []
        local_path = urllib.parse.parse_qs(urllib.parse.urlsplit(old_cover).query).get('path', [''])[0] if old_cover.startswith('/api/file?') else ''
        existing = None
        for resource in files:
            path = Path(resource['download_dir'])/resource['name']
            if str(path) != local_path and resource.get('url') not in urls and not Path(resource['name']).stem.endswith('_cover'):
                continue
            try:
                file_type(path)
                existing = path
                break
            except (OSError, ValueError):
                pass
        if existing and str(existing) == local_path:
            skipped.append({'id': task['id'], 'reason': 'already has a local cover'})
            continue
        if not urls and not existing:
            skipped.append({'id': task['id'], 'reason': 'no cover URL or local cover'})
            continue
        main = files[0] if files else {}
        directory = Path(main.get('download_dir') or Path('Downloads').resolve())
        if not directory.is_dir():
            directory = Path('Downloads').resolve()
        stem = Path(main.get('name') or task['name'] or 'cover').stem.encode('utf-8')[:190].decode('utf-8', 'ignore')
        plans.append(dict(id=task['id'], platform_id=task['platform_id'], old_cover=old_cover,
                          urls=urls, directory=str(directory), stem=stem,
                          existing_path=str(existing) if existing else None))
    (run_dir/'plan.json').write_text(json.dumps(plans, ensure_ascii=False))
    (run_dir/'skipped.json').write_text(json.dumps(skipped, ensure_ascii=False))
    print(json.dumps(dict(tasks=len(tasks), planned=len(plans), skipped=len(skipped),
                          reuse=sum(bool(p['existing_path']) for p in plans))), flush=True)


def install(server, plan, source, log):
    if plan.get('existing_path'):
        path = Path(plan['existing_path'])
    else:
        extension, _ = file_type(source)
        path = Path(plan['directory']) / ('%s_cover.%s' % (plan['stem'],extension))
        if path.exists() and path.read_bytes() != source.read_bytes():
            path = path.parent/'covers'/str(plan['id'])/path.name
            path.parent.mkdir(parents=True,exist_ok=True)
        if path.exists():
            if path.read_bytes() != source.read_bytes():
                raise ValueError('destination already exists with different contents')
        else:
            with open(path,'xb') as target, open(source,'rb') as stream:
                shutil.copyfileobj(stream,target)
    result = attach(server,plan,path,plan.get('source_url') or next(iter(plan['urls']),''))
    log.write(json.dumps(result,ensure_ascii=False)+'\n')
    log.flush()


def run_remote(run_dir):
    plans = json.loads((run_dir/'plan.json').read_text())
    server = json.loads((run_dir/'server.json').read_text())
    stage = run_dir/'nas_files'
    stage.mkdir(exist_ok=True)
    done = 0
    failures = []
    def work(plan):
        if plan['existing_path']:
            return plan
        return download(plan,stage,6)
    with open(run_dir/'completed.jsonl','a') as log, concurrent.futures.ThreadPoolExecutor(max_workers=16) as pool:
        for result in pool.map(work,plans):
            if 'error' not in result:
                try:
                    install(server,result,stage/result.get('downloaded_file','unused'),log)
                    done += 1
                except Exception as error:
                    result['error'] = str(error)
                    result['stage'] = 'attach'
            if 'error' in result:
                failures.append(result)
            if (done+len(failures)) % 250 == 0:
                print(json.dumps(dict(processed=done+len(failures),completed=done,failed=len(failures))),flush=True)
    (run_dir/'failures.json').write_text(json.dumps(failures,ensure_ascii=False))
    print(json.dumps(dict(completed=done,failed=len(failures),platform_failures=dict(collections.Counter(p['platform_id'] for p in failures)))),flush=True)


def run_local(run_dir):
    plans = [plan for plan in json.loads((run_dir/'failures.json').read_text()) if plan.get('stage') != 'attach']
    stage = run_dir/'incoming'
    stage.mkdir(exist_ok=True)
    results, failures = [], []
    with concurrent.futures.ThreadPoolExecutor(max_workers=12) as pool:
        for result in pool.map(lambda p:download(p,stage,15),plans):
            if 'downloaded_file' in result:
                result.pop('error',None)
                results.append(result)
            else:
                failures.append(result)
            if (len(results)+len(failures)) % 100 == 0:
                print(json.dumps(dict(processed=len(results)+len(failures),downloaded=len(results),failed=len(failures))),flush=True)
    (stage/'local_results.json').write_text(json.dumps(results,ensure_ascii=False))
    (run_dir/'local_failures.json').write_text(json.dumps(failures,ensure_ascii=False))
    print(json.dumps(dict(downloaded=len(results),failed=len(failures),platform_failures=dict(collections.Counter(p['platform_id'] for p in failures)))),flush=True)


def import_local(run_dir):
    server = json.loads((run_dir/'server.json').read_text())
    stage = run_dir/'incoming'
    results = json.loads((stage/'local_results.json').read_text())
    with open(run_dir/'completed.jsonl','a') as log:
        for result in results:
            install(server,result,stage/result['downloaded_file'],log)
    print(json.dumps(dict(imported=len(results))),flush=True)


def api_json(server, path, body=None):
    request = urllib.request.Request(server.rstrip('/') + path,
        data=json.dumps(body).encode() if body is not None else None,
        headers={'Content-Type': 'application/json'})
    with urllib.request.urlopen(request, timeout=60) as response:
        payload = json.load(response)
    if payload.get('code') != 0:
        raise ValueError('API error: %s' % payload)
    return payload['data']


def main():
    if len(sys.argv) > 1 and sys.argv[1] == '--worker':
        mode, run_dir = sys.argv[2], Path(sys.argv[3]).resolve()
        run_dir.mkdir(parents=True,exist_ok=True)
        {'prepare':prepare,'remote':run_remote,'import':import_local}[mode](run_dir)
        return
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--server', required=True)
    parser.add_argument('--remote-server', default='http://127.0.0.1:2022', help='API URL reachable from the NAS worker')
    parser.add_argument('--ssh-host', required=True)
    parser.add_argument('--ssh-port', type=int, default=22)
    parser.add_argument('--remote-dir', required=True)
    scope = parser.add_mutually_exclusive_group(required=True)
    scope.add_argument('--first', action='store_true', help='Only the newest record in API list order')
    scope.add_argument('--task-id', type=int, help='Only the specified download task')
    scope.add_argument('--all', action='store_true', help='All records present at the start of the run')
    args = parser.parse_args()
    if args.task_id is not None and args.task_id <= 0:
        parser.error('--task-id must be positive')
    if args.ssh_host.startswith('-') or any(c.isspace() for c in args.ssh_host):
        parser.error('invalid SSH host')
    if not args.remote_dir.startswith('/') or args.remote_dir == '/':
        parser.error('--remote-dir must be the absolute application directory')
    # An invalid request checks endpoint availability without changing any records.
    probe = urllib.request.Request(args.server.rstrip('/')+'/api/v1/download_task/attach_file',
        data=b'{}', headers={'Content-Type': 'application/json'})
    with urllib.request.urlopen(probe, timeout=30) as response:
        if json.load(response).get('code') != 400:
            raise ValueError('unexpected attach_file validation response')
    if args.task_id is not None:
        tasks = [api_json(args.server, '/api/v1/download_task/detail?id=%d' % args.task_id)]
    else:
        tasks = []
        page, page_size = 1, 1 if args.first else 100
        while True:
            data = api_json(args.server, '/api/v1/download_task/list?page=%d&page_size=%d' % (page,page_size))
            batch = data.get('list', [])
            tasks.extend(batch)
            if args.first or not batch or len(tasks) >= data['total']:
                break
            page += 1
    if not tasks:
        print('No download records found.')
        return
    if len({task['id'] for task in tasks}) != len(tasks):
        raise ValueError('API pagination changed during collection; rerun to obtain a consistent selection')
    run_name = 'cover-backfill-' + time.strftime('%Y%m%d-%H%M%S')
    remote_run = str(Path(args.remote_dir)/'backups'/run_name)
    print(json.dumps(dict(selected=len(tasks),first_task_id=tasks[0]['id'],remote_run=remote_run)),flush=True)
    # Keep failure manifests and downloaded files for inspection and targeted retries.
    local_run = Path(tempfile.mkdtemp(prefix=run_name+'-'))
    print('Local results: %s' % local_run,flush=True)
    snapshot_path = local_run/'snapshot.json'
    for task in tasks:
        if not task.get('cover_url') and task.get('content_id'):
            content = api_json(args.server, '/api/content/detail?' + urllib.parse.urlencode({'id': task['content_id']}))
            task['content_cover'] = content.get('cover_url')
    snapshot_path.write_text(json.dumps(tasks, ensure_ascii=False))
    server_path = local_run/'server.json'
    server_path.write_text(json.dumps(args.remote_server))
    ssh = ['ssh','-p',str(args.ssh_port),'-o','BatchMode=yes',args.ssh_host]
    def remote(command, **kwargs):
        return subprocess.run(ssh+[command],check=True,**kwargs)
    quoted_run = shlex.quote(remote_run)
    remote('umask 077; mkdir -p '+quoted_run)
    for source, name in ((Path(__file__),'backfill.py'),(snapshot_path,'snapshot.json'),(server_path,'server.json')):
        with open(source,'rb') as stream:
            remote('cat > '+shlex.quote(remote_run+'/'+name),stdin=stream)
    def worker(mode):
        remote('cd '+shlex.quote(args.remote_dir)+' && python3 '+shlex.quote(remote_run+'/backfill.py')+' --worker '+mode+' '+quoted_run)
    worker('prepare')
    worker('remote')
    for name in ('failures.json','plan.json','skipped.json'):
        with open(local_run/name,'wb') as stream:
            remote('cat '+shlex.quote(remote_run+'/'+name),stdout=stream)
    failures = json.loads((local_run/'failures.json').read_text())
    attachment_failures = [failure for failure in failures if failure.get('stage') == 'attach']
    download_failures = [failure for failure in failures if failure.get('stage') != 'attach']
    if attachment_failures:
        print('NAS could not attach %d files; details are retained in failures.json.' % len(attachment_failures),flush=True)
    if download_failures:
        print('Downloading %d NAS failures on this computer...' % len(download_failures),flush=True)
        run_local(local_run)
        with tarfile.open(local_run/'incoming.tar','w') as archive:
            archive.add(local_run/'incoming',arcname='incoming')
        with open(local_run/'incoming.tar','rb') as stream:
            remote('tar -xf - -C '+quoted_run,stdin=stream)
        worker('import')
    with open(local_run/'completed.jsonl','wb') as stream:
        remote('cat '+shlex.quote(remote_run+'/completed.jsonl'),stdout=stream)
    completed = [json.loads(line) for line in (local_run/'completed.jsonl').read_text().splitlines()]
    verification_sample = completed if len(completed) <= 10 else completed[:5]+completed[-5:]
    for item in verification_sample:
        detail = api_json(args.server,'/api/v1/download_task/detail?id=%d' % item['task_id'])
        if detail['cover_url'] != item['cover_url'] or not any(file['id'] == item['resource_id'] and file['exists'] for file in detail['files']):
            raise ValueError('API did not return the linked local cover for task %d' % item['task_id'])
        # The same-origin file endpoint is what download/content views consume.
        with urllib.request.urlopen(args.server.rstrip('/')+item['cover_url'],timeout=30) as response:
            image_type(response.read(32))
        print(json.dumps(dict(verified_task_id=item['task_id'],resource_id=item['resource_id'],size=item['size'],cover_url=item['cover_url']),ensure_ascii=False),flush=True)
    remaining = json.loads((local_run/'local_failures.json').read_text()) if (local_run/'local_failures.json').exists() else []
    print(json.dumps(dict(selected=len(tasks),completed=len(completed),skipped=len(json.loads((local_run/'skipped.json').read_text())),failed=len(remaining)+len(attachment_failures),verified=len(verification_sample),remote_results=remote_run,local_results=str(local_run))),flush=True)
    if remaining or attachment_failures:
        raise SystemExit(1)


if __name__ == '__main__':
    main()
