"""DATA-only first failed body attempt; never evidence that a retry or directory succeeded."""
from pathlib import Path
import importlib.util
import hashlib

PREFIX=b'YNX_NYM_QA_BODY_RECOVERY_V1 '


def public_recovery(stderr,run_id,*,terminal_capture_complete):
    if terminal_capture_complete is not True or not isinstance(stderr,bytes) or len(stderr)>524288:
        return None
    lines=[line[len(PREFIX):] for line in stderr.split(b'\n')[:-1] if line.startswith(PREFIX)]
    if len(lines)!=1 or not 0<len(lines[0])<=512:
        return None
    # Same closed typed body-frame schema and byte bounds as the original
    # terminal failure parser; only idle/body transport may plan one recovery.
    path=Path(__file__).resolve().parents[3]/'qa-glue/qa_directory_body_failure.py'
    if path.is_symlink() or hashlib.sha256(path.read_bytes()).hexdigest()!='58d44ccff2e21a106a0d81bc7a69509e87f95dbd0a2960591015f68ecb0038e1':
        return None
    spec=importlib.util.spec_from_file_location('closed_body_parser',path)
    parser=importlib.util.module_from_spec(spec);spec.loader.exec_module(parser)
    record=parser.public_body_failure(parser.PREFIX+lines[0]+b'\n',run_id,
        ['qa-directory-body-idle','qa-directory-body-transport'],terminal_capture_complete=True)
    if record is None or record['reason'] not in ('qa-directory-body-idle','qa-directory-body-transport'):
        return None
    return {'firstBodyAttempt':record,'sessionRecoveryBudget':1,'retryPlanned':True,
            'retryCompletionProven':False,'NoProductionAuthority':True}
