"""Bounded status-frame decoder for the source-only atomic-birth candidate.

No launching, PID operations, or FD ownership is implemented here. An empty
pipe at EOF does not prove exec or readiness: the child may have died first.
"""
import struct


class ExecStatus:
    def __init__(self):
        self._data = bytearray()
        self._state = 'PENDING'
        self._failure = None
        self._io_failure = None
        self._received = 0

    def feed(self, chunk):
        if self._state != 'PENDING':
            raise ValueError('original status stream already terminal')
        if type(chunk) is not bytes or not chunk:
            raise ValueError('nonempty original bytes required')
        self._received += len(chunk)
        if self._received > 8:
            self._state = 'UNKNOWN'
        else:
            self._data.extend(chunk)
        return self.snapshot()

    def eof(self):
        if self._state != 'PENDING':
            raise ValueError('original status stream already terminal')
        if not self._data:
            self._state = 'EOF_NO_REPORTED_ERROR'
        elif len(self._data) != 8:
            self._state = 'UNKNOWN'
        else:
            stage, number = struct.unpack('=Ii', self._data)
            if not 1 <= stage <= 12 or not 1 <= number <= 4095:
                self._state = 'UNKNOWN'
            else:
                self._failure = {'stage': stage, 'errno': number}
                self._state = 'ERROR'
        return self.snapshot()

    def read_failed(self, error):
        if self._state != 'PENDING':
            raise ValueError('original status stream already terminal')
        if not isinstance(error, BaseException):
            raise TypeError('original read exception required')
        try:
            message = str(error)
        except BaseException:
            message = '<unavailable>'
        self._io_failure = {'errorType': type(error).__name__, 'message': message}
        self._state = 'UNKNOWN'
        return self.snapshot()

    def snapshot(self):
        return {'state': self._state,
                'failure': None if self._failure is None else dict(self._failure),
                'ioFailure': None if self._io_failure is None else dict(self._io_failure),
                'receivedBytes': self._received, 'execProven': False,
                'businessReady': False}
