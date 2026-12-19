"""Observe two package processes receiving one inherited fd without touching launchd."""
import hashlib, os, socket, sys, tempfile

def check(condition):
    if not condition:
        raise RuntimeError('INTAKE_INHERITANCE_CHECK')

def main(node, private):
    check(os.getuid() != 0 and os.getuid() == os.geteuid() and os.getgid() == os.getegid())
    check(os.path.realpath(private) == private and os.stat(private).st_uid == os.getuid())
    check(os.stat(private).st_mode & 0o7777 == 0o700 and os.path.realpath(node) == node)
    sha = hashlib.sha256()
    with open(node, 'rb') as source:
        for block in iter(lambda: source.read(131072), b''):
            sha.update(block)
    check(sha.hexdigest() == 'af2ae32b3a2d58e945a6d7620ee1af5f89826211ffa842c10afacd88a5bf6ffd')
    os.umask(0o077)
    observer = os.path.join(os.path.dirname(os.path.realpath(__file__)), 'process.mjs')
    os.chdir(tempfile.mkdtemp(prefix='observe-',dir=private))
    # Keep the observer out of fd 3. Only the current receiver should have it.
    with open(os.devnull, 'rb') as occupy, socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as bound:
        check(bound.fileno() != 3)
        bound.bind('review.sock')
        bound.listen(2)
        inode = os.lstat('review.sock').st_ino
        script="""
            import {createServer} from 'node:net';
            import {execFileSync} from 'node:child_process';
            import {lstatSync} from 'node:fs';
            import {pathToFileURL} from 'node:url';
            import {once} from 'node:events';
            import assert from 'node:assert/strict';
            const {descriptor,command,mapping}=await import(pathToFileURL(process.argv[1]));
            const server=createServer(peer=>peer.destroy());
            server.listen({fd:3});
            await once(server,'listening');
            const tool=(path,args)=>execFileSync(path,args,{encoding:'utf8',timeout:6000,
              env:{PATH:'/usr/bin:/bin:/usr/sbin',HOME:'/var/empty',LC_ALL:'C'}});
            const file='review.sock',user=process.getuid();
            const fd=tool('/usr/sbin/lsof',['-nP','-a','-u',String(user),'-U','-F0fptun',file]);
            const holder=descriptor(fd,file,user);
            assert.equal(holder,process.pid);
            const lines=tool('/usr/sbin/lsof',['-nP','-a','-p',String(holder),'-d','txt','-F0Dinf']);
            mapping(lines,holder,process.execPath,lstatSync(process.execPath,{bigint:true}));
            const argv=tool('/bin/ps',['-ww','-p',String(holder),'-o','pid=,ppid=,uid=,gid=,lstart=,command=']);
            assert.throws(()=>command(argv,holder,user,process.getgid()));
            server.close();
        """
        ids=[]
        for _ in range(2):
            args=[node,'--no-global-search-paths','--no-addons','--disable-sigusr1',
                  '--input-type=module','-e',script,observer]
            actions=[(os.POSIX_SPAWN_DUP2,bound.fileno(),3),(os.POSIX_SPAWN_CLOSE,bound.fileno())]
            pid=os.posix_spawn(node,args,{'HOME':'/var/empty','PATH':'/usr/bin:/bin'},file_actions=actions)
            _,status=os.waitpid(pid,0)
            check(status==0 and os.lstat('review.sock').st_ino==inode and pid not in ids)
            ids.append(pid)
        os.unlink('review.sock')
    print("Two distinct Node mappings held fd 3 successively. Both refused as launchd jobs.")
if __name__ == '__main__':
    main(*sys.argv[1:])
