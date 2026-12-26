"""Test sources, run isolated containers with --local, or publish a verified Actions tag."""
import argparse
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile

ROOT=Path(__file__).resolve().parent
PUBLIC=('Dockerfile','.dockerignore','VERSION','backend.py','plugin.js','nginx.conf','start.py')
PLATFORMS=('linux/amd64','linux/arm64')
IMAGE='ghcr.io/alekshas/lampa-vault'

def stage(folder, source=ROOT):
    for name in PUBLIC:
        src=source/name
        if not src.is_file() or src.is_symlink():
            raise SystemExit('Invalid build input: '+name)
        data=src.read_bytes()
        if re.search(rb'192\.168\.|172\.16\.|/Users/|/mnt/tank/|/home/user/|[a-f0-9]{40}|-----BEGIN .*PRIVATE KEY|dckr_pat_',data):
            raise SystemExit('Review private data before publishing: '+name)
        (folder/name).write_bytes(data)

def run(*cmd):
    result=subprocess.run(cmd,cwd=ROOT,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True)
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

def publish(folder, version, builder):
    tag=IMAGE+':'+version
    revision=run('git','-C','release-source','rev-parse','HEAD').strip()
    existing=subprocess.run(['docker','buildx','imagetools','inspect',tag],capture_output=True)
    if existing.returncode==0:
        raise SystemExit('Refusing to overwrite '+tag)
    print('Публикую только',tag,flush=True)
    metadata=folder.parent/'metadata.json'
    run('docker','buildx','build','--builder',builder,'--platform',','.join(PLATFORMS),
        '--tag',tag,'--label','org.opencontainers.image.version='+version,
        '--label','org.opencontainers.image.revision='+revision,
        '--label','org.opencontainers.image.source=https://github.com/Alekshas/lampa-vault',
        '--metadata-file',str(metadata),'--push',str(folder))
    digest=json.loads(metadata.read_text())['containerimage.digest']
    info=json.loads(run('docker','buildx','imagetools','inspect','--raw',IMAGE+'@'+digest))
    actual={p.get('os','')+'/'+p.get('architecture','') for p in (m.get('platform',{}) for m in info['manifests'])}
    if not actual.issuperset(PLATFORMS):
        raise SystemExit('Incomplete image index for '+tag)
    print('PUBLISHED',tag,digest,*PLATFORMS,flush=True)
    with open(os.environ['GITHUB_STEP_SUMMARY'],'a') as summary:
        summary.write(f'`{tag}` · linux/amd64, linux/arm64\n\n`{digest}`\n')

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    mode=parser.add_mutually_exclusive_group()
    mode.add_argument('--local',action='store_true')
    mode.add_argument('--push',action='store_true')
    parser.add_argument('--builder')
    parser.add_argument('--tag')
    args=parser.parse_args()
    # A manual retry uses the current workflow but only the tested tag's files.
    event,ref=os.getenv('GITHUB_EVENT_NAME'),os.getenv('GITHUB_REF')
    if args.push and not (args.tag and args.builder and os.getenv('GITHUB_ACTIONS')=='true'
                          and os.getenv('GITHUB_REPOSITORY')=='Alekshas/lampa-vault'
                          and ((event=='push' and ref=='refs/tags/'+args.tag)
                               or (event=='workflow_dispatch' and ref=='refs/heads/main'))):
        parser.error('Publish from the GitHub Actions workflow after verification')
    source=ROOT/'release-source' if args.push else ROOT
    version=(source/'VERSION').read_text().strip()
    if not re.fullmatch(r'[0-9]+\.[0-9]+\.[0-9]+(?:-beta\.[0-9]+)?',version):
        raise SystemExit('Expected a release or beta version')
    if args.tag is not None:
        check_tag(version,args.tag,source)
    with tempfile.TemporaryDirectory() as name:
        folder=Path(name)/'context'
        folder.mkdir()
        stage(folder,source)
        if args.push:
            publish(folder,version,args.builder)
            return
        print('Проверяю плагин, API и Compose',version,flush=True)
        tests=run(sys.executable,'-B','test.py','-v')
        print(next(line for line in tests.splitlines() if line.startswith('Ran ')),'+ JS OK',flush=True)
        for test in ('test_main.py','test_chain.py','test_sync.py'):
            print('\n'.join(line for line in run(sys.executable,'-B',test).splitlines()
                            if line.startswith('PASS ')),flush=True)
        if not args.local:
            return
        if any((ROOT/n).read_bytes()!=(folder/n).read_bytes() for n in PUBLIC):
            raise SystemExit('Build inputs changed during tests')
        local='lampa-vault-test:'+version
        print('Локальная сборка и проверка контейнера без доступа к сети',flush=True)
        run('docker','build','--tag',local,str(folder))
        flags=['docker','run','--rm','--network','none','--read-only','--cap-drop=ALL',
               '--security-opt=no-new-privileges','--tmpfs','/tmp:uid=1000,gid=1000,mode=0700,size=64m',
               '--volume','/state','-e','NAS_HOST=127.0.0.1:9121','-e','NAS_SUBNET=127.0.0.0/8',
               '-e','NAS_GATEWAY=127.0.0.1','-e','EXTRA_ORIGINS=http://127.0.0.1:9118',
               '--entrypoint','python',local,'-B','-u','-c']
        run(*flags,(ROOT/'smoke.py').read_text())
        print('CONTAINER OK',local,flush=True)
        print(run(sys.executable,'-B','test_split.py').strip(),flush=True)

if __name__=='__main__':
    main()
