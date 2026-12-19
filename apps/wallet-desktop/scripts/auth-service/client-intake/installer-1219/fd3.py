"""Test the exact packaged Node fd hand-off locally, without launching any system service."""
import hashlib, os, socket, sys, tempfile

def check(value):
    if not value:
        raise RuntimeError("INTAKE_FD_TEST")

def main(node, private):
    check(os.getuid() != 0 and os.getuid() == os.geteuid() and os.getgid() == os.getegid())
    check(os.path.realpath(private) == private and os.stat(private).st_uid == os.getuid())
    check(os.stat(private).st_mode & 0o7777 == 0o700 and os.path.realpath(node) == node)
    with open(node,'rb') as f:
        sha = hashlib.sha256()
        for chunk in iter(lambda: f.read(65536), b''):
            sha.update(chunk)
    check(sha.hexdigest() == 'af2ae32b3a2d58e945a6d7620ee1af5f89826211ffa842c10afacd88a5bf6ffd')
    os.umask(0o077)
    os.chdir(tempfile.mkdtemp(prefix='fd3-',dir=private))
    # The system service uses an absolute path. This QA path is deliberately relative
    # inside a unique 0700 directory to fit sockaddr_un.sun_path on this Mac.
    sock='packet.sock'
    script="""
        import {createServer} from 'node:net';
        const listener=createServer({allowHalfOpen:true},s=>{
          const chunks=[];
          s.on('data',b=>chunks.push(b));
          s.once('end',()=>{s.end(Buffer.concat(chunks)); listener.close();});
        });
        const timer=setTimeout(()=>process.exit(46),5000);
        listener.once('close',()=>clearTimeout(timer));
        listener.listen({fd:3});
    """
    with socket.socket(socket.AF_UNIX,socket.SOCK_STREAM) as bound:
        bound.bind(sock)
        os.chmod(sock,0o660)
        bound.listen(2)
        original=os.lstat(sock).st_ino
        for _ in range(2):
            args=[node,'--no-addons','--no-global-search-paths','--disable-sigusr1',
                  '--input-type=module','-e',script]
            actions=[(os.POSIX_SPAWN_DUP2,bound.fileno(),3)]
            if bound.fileno()!=3:
                actions.append((os.POSIX_SPAWN_CLOSE,bound.fileno()))
            pid=os.posix_spawn(node,args,{'HOME':'/var/empty','PATH':'/usr/bin:/bin'},file_actions=actions)
            try:
                with socket.socket(socket.AF_UNIX,socket.SOCK_STREAM) as peer:
                    peer.settimeout(7)
                    peer.connect(sock)
                    peer.sendall(b'public-data-only')
                    peer.shutdown(socket.SHUT_WR)
                    with peer.makefile('rb') as response:
                        check(response.read(128)==b'public-data-only')
            finally:
                _,status=os.waitpid(pid,0)
            check(status==0 and os.lstat(sock).st_ino==original)
        os.unlink(sock)
    print("FD3_NODE_ONLY: two processes accepted the same bound local socket. No launchd, identity or admission.")
if __name__=='__main__':
    main(*sys.argv[1:])
