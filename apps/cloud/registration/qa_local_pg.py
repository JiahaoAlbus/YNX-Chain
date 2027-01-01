"""Disposable macOS PostgreSQL 16 for public review QA. No TCP or existing cluster."""
from pathlib import Path
import os
import shutil
import subprocess
import sys
import tempfile
import time


class LocalReviewPG:
    def __init__(self, binaries, out):
        if sys.platform != 'darwin' or os.geteuid() == 0 or binaries.resolve(strict=True) != binaries:
            raise ValueError('unprivileged macOS and canonical binary directory required')
        self.bin = binaries
        self.env = {'LC_ALL': 'C', 'PATH': '/usr/bin:/bin'}
        version = subprocess.check_output([self.bin/'postgres', '--version'], env=self.env, text=True)
        if not version.startswith('postgres (PostgreSQL) 16.'):
            raise ValueError('requires PostgreSQL 16')
        self.log = (out/'private-postgres.log').open('xb')
        self.root = Path(tempfile.mkdtemp(prefix='ynx-review-', dir='/private/tmp'))
        self.identity = self.root.stat()
        self.env['HOME'] = str(self.root)
        self.data = self.root/'data'
        self.server = None
        self.id = self.root.name

    def initialize(self):
        subprocess.run([self.bin/'initdb', '-D', self.data, '-U', 'postgres', '--no-locale',
                        '--encoding=UTF8', '--auth-local=trust', '--auth-host=reject'],
                       cwd=self.root, env=self.env, stdout=self.log, stderr=self.log, check=True)
        self.start()

    def start(self):
        if self.server is not None:
            raise RuntimeError('previous postmaster still retained')
        self.server = subprocess.Popen([self.bin/'postgres', '-D', self.data, '-k', self.root,
                                        '-p', '5432', '-c', 'listen_addresses=',
                                        '-c', 'unix_socket_permissions=0700', '-c', 'shared_buffers=16MB'],
                                       cwd=self.root, env=self.env, stdout=self.log, stderr=self.log)
        for _ in range(150):
            if self.server.poll() is not None:
                raise RuntimeError('private postmaster exited')
            if (self.root/'.s.PGSQL.5432').is_socket():
                try:
                    if self.sql('postgres', "SELECT current_setting('listen_addresses')='' AND "
                               "inet_server_addr() IS NULL AND current_setting('data_directory')="
                               f"'{self.data}' AND current_setting('unix_socket_directories')='{self.root}'") != 't':
                        raise RuntimeError('cluster identity mismatch')
                    print('Private socket only, postmaster', self.server.pid, flush=True)
                    return
                except subprocess.CalledProcessError:
                    pass
            time.sleep(.1)
        raise RuntimeError('private postmaster readiness timeout')

    def sql(self, db, stmt):
        if self.server is None or self.server.poll() is not None:
            raise RuntimeError('lost private postmaster')
        return subprocess.check_output([self.bin/'psql', '-XAtqw', '-v', 'ON_ERROR_STOP=1',
                                        '-h', self.root, '-p', '5432', '-U', 'postgres', '-d', db,
                                        '-c', stmt], env=self.env, cwd=self.root, stderr=self.log,
                                       text=True, timeout=30).strip()

    def stop(self):
        if self.server is not None:
            self.server.terminate()
            if self.server.wait(timeout=30) != 0:
                raise RuntimeError('unexpected postmaster exit')
            self.server = None

    def restart(self):
        self.stop()
        self.start()

    def close(self):
        self.stop()
        self.log.close()
        if self.root.resolve() != self.root or not os.path.samestat(self.identity, self.root.stat()):
            raise RuntimeError('private directory changed')
        shutil.rmtree(self.root)
