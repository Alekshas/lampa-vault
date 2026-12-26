"""No arguments = tests only. --local = local smoke test. --push = beta tag only."""
import argparse
import json
from pathlib import Path
import re
import subprocess
import sys
import tempfile

ROOT=Path(__file__).resolve().parent
PUBLIC=('Dockerfile','.dockerignore','VERSION','backend.py','plugin.js','nginx.conf','start.py')
PLATFORMS=('linux/amd64','linux/arm64')

def stage(folder):
    for name in PUBLIC:
        src=ROOT/name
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

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    mode=parser.add_mutually_exclusive_group()
    mode.add_argument('--local',action='store_true')
    mode.add_argument('--push',action='store_true')
    parser.add_argument('--builder',default='lzp-multiarch')
    args=parser.parse_args()
    version=(ROOT/'VERSION').read_text().strip()
    if not re.fullmatch(r'2\.\d+\.\d+-beta\.\d+',version):
        raise SystemExit('Only a 2.x beta tag is allowed')
    tag='alekshas/lampa-vault:'+version
    with tempfile.TemporaryDirectory() as name:
        folder=Path(name)
        stage(folder)
        print('Проверяю плагин, API и Compose',version,flush=True)
        tests=run(sys.executable,'-B','test.py','-v')
        print(next(line for line in tests.splitlines() if line.startswith('Ran ')),'+ JS OK',flush=True)
        for test in ('test_main.py','test_chain.py','test_sync.py'):
            print('\n'.join(line for line in run(sys.executable,'-B',test).splitlines()
                            if line.startswith('PASS ')),flush=True)
        if not args.local and not args.push:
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
        if not args.push:
            return
        print('Публикую только',tag,flush=True)
        run('docker','buildx','inspect',args.builder,'--bootstrap')
        run('docker','buildx','build','--builder',args.builder,'--platform',','.join(PLATFORMS),
            '--tag',tag,'--label','org.opencontainers.image.version='+version,'--push',str(folder))
        info=json.loads(run('docker','buildx','imagetools','inspect','--raw',tag))
        actual={p.get('os','')+'/'+p.get('architecture','') for p in (m.get('platform',{}) for m in info['manifests'])}
        if not actual.issuperset(PLATFORMS):
            raise SystemExit('Incomplete image index for '+tag)
        print('PUBLISHED',tag,*PLATFORMS,flush=True)

if __name__=='__main__':
    main()
