"""Test sources, prepare deployment files, or publish a verified Actions tag."""
import argparse
import hashlib
import http.client
import json
import os
from pathlib import Path
import re
import runpy
import shutil
import subprocess
import sys
import tempfile
from zipfile import ZipFile, ZIP_DEFLATED

ROOT=Path(__file__).resolve().parent
RUNTIME=('VERSION','container/start.py','container/gateway.py','container/nginx.conf','container/home-proxy.conf','server/backend.py','server/downloads.py','server/archives.py','server/history.py',
         'server/infuse.py','server/media_duration.py','server/zidoo.py','server/qbittorrent.py','server/settings.py','server/errors.py','container/profile-owner.js')
PUBLIC=RUNTIME+('Dockerfile','.dockerignore','container/bundle.py','client/main.js','client/library.js',
                'client/calendar.js','client/season-marks.js','client/episodes.js','client/playback.js','client/files.js',
                'client/downloads.js','client/sync.js','client/external.js','client/styles.css',
                'client/vault.js','client/vault-menu.js','client/vault-grid.js',
                'client/vault-menu.css','client/vault-grid.css','client/file-ui.css')
TESTS=('test.py','test_archives.py','test_qbt_url.py','test_history_start.py','test_main.py','test_chain.py','test_sync.py','test_split.py','smoke.py',
       'harness.js','test.js','test_capture8.js','test_vault_grid.js','test_files_ui.js','test_chain.js','test_sync.js',
       'test_infuse.py','test_infuse.js','test_media_duration.py','fixtures/lampac.yml','fixtures/lampac-beta23.yml','test_gateway.py')
DEPLOY=('deploy/compose.yml','deploy/portainer/START.txt','deploy/portainer/HELP.txt',
        'deploy/portainer/portainer.env.example')
PLATFORMS=('linux/amd64','linux/arm64')
APP_FILES=('plugin.js',)+tuple(Path(n).name for n in RUNTIME)
REPOSITORY='alekshas/lampa-vault'
IMAGE='ghcr.io/'+REPOSITORY
VERSION_PATTERN=r'[0-9]+\.[0-9]+\.[0-9]+(?:-(?:alpha|beta)\.[0-9]+)?'

def prepare_release(version, root=ROOT):
    """Keep the checked-in stacks usable as-is and package only the public kit."""
    updates={}
    for path in (root/'deploy/compose.yml',root/'tests/fixtures/lampac.yml'):
        pattern=r'(?m)^    image: '+re.escape(IMAGE)+':'+VERSION_PATTERN+'$'
        updates[path],count=re.subn(pattern,'    image: '+IMAGE+':'+version,path.read_text())
        if count!=1:
            raise SystemExit('Expected one Lampa Vault image in '+str(path))
    template=updates[root/'deploy/compose.yml']
    origin='${LAMPA_URL:?Set LAMPA_URL}'
    if template.count(origin)!=1:
        raise SystemExit('Expected one required LAMPA_URL in deploy/compose.yml')
    kit=root/'deploy/portainer'
    example=(kit/'portainer.env.example').read_text()
    if any(not re.fullmatch('[A-Z_]+=',line) for line in example.splitlines()):
        raise SystemExit('Keep portainer.env.example empty of values')
    target=root/'release'/f'lampa-vault-portainer-{version}.zip'
    target.parent.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=target.parent) as tmp:
        archive=Path(tmp)/target.name
        with ZipFile(archive,'w',ZIP_DEFLATED) as package:
            package.writestr('lampa-vault.yml',template.replace(origin,'${LAMPA_URL:-http://lampa.mx}'))
            package.writestr('portainer.env.example',example)
            for name in ('START.txt','HELP.txt'):
                package.write(kit/name,name)
        for path,data in updates.items():
            path.write_text(data)
        archive.replace(target)
    return target

def source_file(source, name):
    """Reject symlinks in the source root, subdirectories and file itself."""
    path=source
    for part in Path(name).parts:
        if path.is_symlink():
            raise SystemExit('Invalid build input: '+name)
        path=path/part
    if path.is_symlink() or not path.is_file():
        raise SystemExit('Invalid build input: '+name)
    return path

def stage(folder, source=ROOT):
    for name in PUBLIC:
        data=source_file(source,name).read_bytes()
        scan=data
        if name=='Dockerfile':
            # Only the pinned base image may carry a long hexadecimal value.
            scan=re.sub(rb'\AFROM python:3\.13-alpine@sha256:[a-f0-9]{64} AS base\n',b'',data)
        if name=='container/gateway.py':
            # Only these literal RFC 1918 ranges, never a deployment address.
            scan=scan.replace(b"'172.16.0.0/12'",b'').replace(b"'192.168.0.0/16'",b'')
        if re.search(rb'192\.168\.|172\.16\.|/Users/|/mnt/tank/|/home/user/|[a-f0-9]{40}|-----BEGIN .*PRIVATE KEY|dckr_pat_',scan):
            raise SystemExit('Review private data before publishing: '+name)
        (folder/name).parent.mkdir(parents=True,exist_ok=True)
        (folder/name).write_bytes(data)

def prepare_work(work, context, source=ROOT):
    """Run tests against the same flat /app layout and client bundle as Docker."""
    work.mkdir()
    for name in RUNTIME:
        shutil.copyfile(context/name,work/Path(name).name)
    assemble=runpy.run_path(str(context/'container/bundle.py'))['assemble']
    (work/'plugin.js').write_text(assemble(context/'client'))
    for name in TESTS+DEPLOY:
        src=source_file(source,name if name in DEPLOY else 'tests/'+name)
        (work/name).parent.mkdir(parents=True,exist_ok=True)
        shutil.copyfile(src,work/name)

def run(*cmd, cwd=ROOT, env=None):
    result=subprocess.run(cmd,cwd=cwd,env=env,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True)
    if result.returncode:
        print('\n'.join(result.stdout.splitlines()[-42:]),flush=True)
        sys.exit(result.returncode)
    return result.stdout

def check_tag(version, tag, source=ROOT):
    if tag != 'v'+version:
        raise SystemExit('Git tag must match v'+version)
    entry=f'## [{version}](https://github.com/Alekshas/lampa-vault/tree/{tag})'
    if not any(line.startswith(entry) for line in (source/'CHANGELOG.md').read_text().splitlines()):
        raise SystemExit('Missing changelog entry for '+tag)

def ghcr(path, headers):
    conn=http.client.HTTPSConnection('ghcr.io',timeout=30)
    try:
        conn.request('GET',path,headers=headers)
        response=conn.getresponse()
        return response.status,response.getheader('Docker-Content-Digest'),response.read()
    except (OSError,http.client.HTTPException):
        raise SystemExit('Cannot reach GHCR') from None
    finally:
        conn.close()

def registry_json(data):
    try:
        payload=json.loads(data)
    except ValueError:
        raise SystemExit('Invalid GHCR response') from None
    if not isinstance(payload,dict):
        raise SystemExit('Invalid GHCR response')
    return payload

def manifest(version):
    # Check what a public pull sees. A proxy 404, missing package or failed login
    # is not confirmation that the requested version is free.
    status,_,data=ghcr('/token?service=ghcr.io&scope=repository:'+REPOSITORY+':pull',{})
    token=registry_json(data).get('token') if status==200 else None
    if not isinstance(token,str) or not token:
        raise SystemExit(f'Cannot get GHCR pull token (HTTP {status})')
    status,digest,data=ghcr('/v2/'+REPOSITORY+'/manifests/'+version,{
        'Authorization':'Bearer '+token,
        'Accept':'application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json, '
                 'application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json',
    })
    if status==404:
        errors=registry_json(data).get('errors')
        if (isinstance(errors,list) and len(errors)==1 and isinstance(errors[0],dict)
                and errors[0].get('code')=='MANIFEST_UNKNOWN'):
            return None
    if status!=200:
        raise SystemExit(f'Cannot resolve GHCR tag {version} (HTTP {status})')
    if digest!='sha256:'+hashlib.sha256(data).hexdigest():
        raise SystemExit('Invalid GHCR manifest digest for '+version)
    return digest,registry_json(data)

def publish(folder, version, builder):
    tag=IMAGE+':'+version
    revision=run('git','-C','release-source','rev-parse','HEAD').strip()
    if manifest(version) is not None:
        raise SystemExit('Refusing to overwrite '+tag)
    print('Публикую только',tag,flush=True)
    metadata=folder.parent/'metadata.json'
    run('docker','buildx','build','--builder',builder,'--platform',','.join(PLATFORMS),
        '--tag',tag,'--label','org.opencontainers.image.version='+version,
        '--label','org.opencontainers.image.revision='+revision,
        '--label','org.opencontainers.image.source=https://github.com/Alekshas/lampa-vault',
        '--metadata-file',str(metadata),'--push',str(folder))
    digest=json.loads(metadata.read_text())['containerimage.digest']
    published=manifest(version)
    if published is None or published[0]!=digest:
        raise SystemExit('Published tag does not match the build digest: '+tag)
    info=published[1]
    actual={p.get('os','')+'/'+p.get('architecture','') for p in (m.get('platform',{}) for m in info['manifests'])}
    if not actual.issuperset(PLATFORMS):
        raise SystemExit('Incomplete image index for '+tag)
    print('PUBLISHED',tag,digest,*PLATFORMS,flush=True)
    with open(os.environ['GITHUB_STEP_SUMMARY'],'a') as summary:
        summary.write(f'`{tag}` · linux/amd64, linux/arm64\n\n`{digest}`\n')

def test_image(work, folder, version, base_version=None, published=False):
    """Build only on the Actions runner. Local Docker uses the same GHCR image as the NAS."""
    if (os.getenv('GITHUB_ACTIONS')=='true' and os.getenv('GITHUB_REPOSITORY')=='Alekshas/lampa-vault'
            and not published and not base_version):
        image='lampa-vault-test:'+version
        run('docker','build','--tag',image,str(folder))
        return image,None
    tag=base_version or version
    image=IMAGE+':'+tag
    print('Загружаю',image,flush=True)
    run('docker','pull',image)
    meta=json.loads(run('docker','image','inspect',image))[0]
    labels=meta['Config'].get('Labels') or {}
    if labels.get('org.opencontainers.image.version')!=tag:
        raise SystemExit('Unexpected image version for '+image)
    if published:
        commit=run('git','rev-parse','--verify','refs/tags/v'+tag+'^{commit}').strip()
        if labels.get('org.opencontainers.image.revision')!=commit:
            raise SystemExit('Unexpected image revision for '+image)
        return image,None
    # Only the public /app payload belongs in the container, never the checkout.
    app=folder.parent/'app'
    app.mkdir()
    for name in APP_FILES:
        shutil.copyfile(work/name,app/name)
        (app/name).chmod(0o444)
    app.chmod(0o755)
    return image,app

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    mode=parser.add_mutually_exclusive_group()
    mode.add_argument('--local',action='store_true')
    mode.add_argument('--published',action='store_true',help='Test the published version without mounting local code')
    parser.add_argument('--base-version',help='Published GHCR version for --local before the new tag exists')
    mode.add_argument('--push',action='store_true')
    mode.add_argument('--prepare-release',action='store_true',help='Update Compose image tags and create the Portainer ZIP')
    parser.add_argument('--builder')
    parser.add_argument('--tag')
    args=parser.parse_args()
    if args.base_version is not None and (not args.local or not re.fullmatch(VERSION_PATTERN,args.base_version)):
        parser.error('Use --base-version X.Y.Z with --local')
    # A manual retry uses the current workflow but only the tested tag's files.
    event,ref=os.getenv('GITHUB_EVENT_NAME'),os.getenv('GITHUB_REF')
    if args.push and not (args.tag and args.builder and os.getenv('GITHUB_ACTIONS')=='true'
                          and os.getenv('GITHUB_REPOSITORY')=='Alekshas/lampa-vault'
                          and ((event=='push' and ref=='refs/tags/'+args.tag)
                               or (event=='workflow_dispatch' and ref=='refs/heads/main'))):
        parser.error('Publish from the GitHub Actions workflow after verification')
    source=ROOT/'release-source' if args.push else ROOT
    version=source_file(source,'VERSION').read_text().strip()
    if not re.fullmatch(VERSION_PATTERN,version):
        raise SystemExit('Expected a release, alpha or beta version')
    if args.tag is not None:
        check_tag(version,args.tag,source)
    if args.prepare_release:
        print(prepare_release(version))
        return
    with tempfile.TemporaryDirectory() as name:
        folder=Path(name)/'context'
        folder.mkdir()
        stage(folder,source)
        if args.push:
            publish(folder,version,args.builder)
            return
        work=Path(name)/'work'
        prepare_work(work,folder)
        def run_test(*args):
            return run(sys.executable,'-B',*args,cwd=work,env=dict(os.environ,PYTHONPATH=str(ROOT)))
        print('Проверяю плагин, API и Compose',version,flush=True)
        tests=run_test('test.py','-v')
        print(next(line for line in tests.splitlines() if line.startswith('Ran ')),'+ JS OK',flush=True)
        for script in ('test_capture8.js','test_vault_grid.js','test_files_ui.js','test_infuse.js'):
            print(run('node',script,cwd=work).strip(),flush=True)
        for test in ('test_main.py','test_chain.py','test_sync.py'):
            print('\n'.join(line for line in run_test(test).splitlines()
                            if line.startswith('PASS ')),flush=True)
        for suite in ('test_qbt_url.py','test_history_start.py','test_archives.py','test_gateway.py',
                      'test_media_duration.py','test_infuse.py'):
            result=run_test(suite,'-v')
            print(suite,next(line for line in result.splitlines() if line.startswith('Ran ')),flush=True)
        if not (args.local or args.published):
            return
        if any(source_file(ROOT,n).read_bytes()!=(folder/n).read_bytes() for n in PUBLIC):
            raise SystemExit('Build inputs changed during tests')
        image,app=test_image(work,folder,version,args.base_version,args.published)
        print('Проверяю контейнер без сети',image,'с локальным /app' if app else 'без подмены файлов',flush=True)
        mount=['--mount','type=bind,source='+str(app)+',target=/app,readonly'] if app else []
        flags=['docker','run','--rm','--pull','never',*mount,'--network','none','--read-only','--cap-drop=ALL',
               '--security-opt=no-new-privileges','--tmpfs','/tmp:uid=1000,gid=1000,mode=0700,size=64m',
               '--volume','/state','-e','NAS_HOST=127.0.0.1:9121','-e','NAS_SUBNET=127.0.0.0/8',
               '-e','NAS_GATEWAY=127.0.0.1','-e','EXTRA_ORIGINS=http://127.0.0.1:9118',
               '--entrypoint','python',image,'-B','-u','-c']
        if args.published:
            expected={n:hashlib.sha256((work/n).read_bytes()).hexdigest() for n in APP_FILES}
            actual=run(*flags,'import hashlib,json,pathlib,sys\n'
                       'print(json.dumps({n:hashlib.sha256(pathlib.Path(n).read_bytes()).hexdigest() for n in sys.argv[1:]}))',
                       *APP_FILES)
            if json.loads(actual)!=expected:
                raise SystemExit('Published /app does not match the tested sources')
        run(*flags,(work/'smoke.py').read_text())
        print('CONTAINER OK',image,flush=True)
        print(run_test('test_split.py',image,*([str(app)] if app else [])).strip(),flush=True)

if __name__=='__main__':
    main()
