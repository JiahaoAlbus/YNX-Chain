"""Exact accepted CA180 QA inputs; never a production permit or refresh API."""
import hashlib
import json
import os
from pathlib import Path
import stat

import mac_cdn_fresh_executor as glue

SECURITY = Path('@LOCAL_WORK_VOLUME@/YNX-large-work/coordination-v5-20261031/owners/P05/r2-20261107/security')
TLS_INPUTS = SECURITY/'nym-ca180-volume-rebind-20261206.22o9nt38/BFCF_QA_TLS_INPUTS_CA180_DEVICE_REBOUND_20261206.json'
TLS_INPUTS_SHA = '1bce74ca34d81665ba9de6cc42a48c3f2519374048df6e5d901cbfb73bfe6646'
DECISION = SECURITY/'nym-ca180-volume-rebind-20261206.22o9nt38/QA-DECISION.json'
DECISION_SHA = '297a5792fcffa4eac98ed96e4d43736da914dd76de72b369ed27e55ed81e1040'
MODERN_PROBE = '/opt/homebrew/Cellar/python@3.13/3.13.3/Frameworks/Python.framework/Versions/3.13/bin/python3.13'
CAPABILITY_CODE = "import ssl,json,_ssl; c=ssl.create_default_context(); print(json.dumps(dict(SSL=ssl.OPENSSL_VERSION,TLS13=ssl.HAS_TLSv1_3,defaultCertRequired=c.verify_mode==ssl.CERT_REQUIRED,defaultHostnameVerification=c.check_hostname,CAStats=c.cert_store_stats(),defaultPaths=ssl.get_default_verify_paths()._asdict(),sslModule=ssl.__file__,sslExtension=_ssl.__file__)))"


def _fixed_json(path, expected):
    fd=os.open(path,os.O_RDONLY|os.O_NONBLOCK|os.O_NOFOLLOW|os.O_CLOEXEC)
    try:
        before=os.fstat(fd)
        if not stat.S_ISREG(before.st_mode) or before.st_uid!=os.getuid() or before.st_nlink!=1 or not 0<before.st_size<=65536:
            raise RuntimeError('modern-TLS-review-file-boundary')
        data=os.read(fd,65537)
        identity=lambda s:(s.st_dev,s.st_ino,s.st_size,s.st_mode,s.st_uid,s.st_nlink,s.st_mtime_ns,s.st_ctime_ns)
        if identity(before)!=identity(os.fstat(fd)) or identity(before)!=identity(path.lstat()) or len(data)!=before.st_size or hashlib.sha256(data).hexdigest()!=expected:
            raise RuntimeError('modern-TLS-review-file-pin')
        return json.loads(data)
    finally:os.close(fd)


def _default_contract(value):
    return (isinstance(value,dict) and value.get('SSL')=='OpenSSL 3.6.4 25 Aug 2026'
        and value.get('TLS13') is True and value.get('defaultHostnameVerification') is True
        and value.get('defaultCertRequired') is True
        and value.get('CAStats')=={'x509':180,'crl':0,'x509_ca':180})


def _bound_manifest():
    decision=_fixed_json(DECISION,DECISION_SHA)
    if (decision.get('schema')!='P05_C_NYM_PUBLIC_CA_SUPPLY_REVIEW_DECISION_V3'
        or decision.get('decision')!='ACCEPTED_EXACT_QA_TLS_INPUT_COHORT'
        or decision.get('acceptedAsNewQATLSCohort') is not True or decision.get('NoProductionAuthority') is not True
        or decision.get('acceptedManifest')!={'path':str(TLS_INPUTS),'sha256':TLS_INPUTS_SHA}):
        raise RuntimeError('modern-TLS-QA-acceptance-binding')
    value=_fixed_json(TLS_INPUTS,TLS_INPUTS_SHA)
    if (value.get('schema')!='P05_EXISTING_MODERN_PYTHON_TLS_INPUTS_V1' or not _default_contract(value)
        or not isinstance(value.get('components'),list) or len(value['components'])!=7):
        raise RuntimeError('modern-TLS-default-verification-contract')
    return value


def modern_component_metadata(verify_hashes=False):
    value=_bound_manifest();result={}
    for item in value['components']:
        locator=Path(item['locator']);resolved=locator.resolve(strict=True)
        if str(resolved)!=item['resolved']:raise RuntimeError('modern-TLS-component-link-changed')
        st=resolved.stat();record=[st.st_dev,st.st_ino,st.st_size,st.st_mtime_ns,st.st_uid,oct(st.st_mode&0o777)]
        expected=[item['device'],item['inode'],item['bytes'],item['mtimeNS'],item['uid'],item['mode']]
        if record!=expected or (verify_hashes and glue.sha(resolved)!=item['sha256']):raise RuntimeError('modern-TLS-component-changed')
        result[str(locator)]=record
    capath=Path(value['capath'])
    inventory=[[str(path.relative_to(capath)),str(path.resolve())] for path in capath.rglob('*')] if capath.exists() else []
    if inventory!=value['capathInventory']:raise RuntimeError('modern-TLS-CA-directory-changed')
    return result


def _require_capability(actual,value):
    paths={'cafile':'/opt/homebrew/etc/openssl@3/cert.pem','capath':value['capath'],
        'openssl_cafile_env':'SSL_CERT_FILE','openssl_cafile':'/opt/homebrew/etc/openssl@3/cert.pem',
        'openssl_capath_env':'SSL_CERT_DIR','openssl_capath':'/opt/homebrew/etc/openssl@3/certs'}
    if (not _default_contract(actual) or set(actual)!={'SSL','TLS13','defaultCertRequired','defaultHostnameVerification','CAStats','defaultPaths','sslModule','sslExtension'}
        or actual['defaultPaths']!=paths or actual['sslModule']!=value['components'][1]['resolved']
        or actual['sslExtension']!=value['components'][2]['resolved']):
        raise RuntimeError('modern-TLS-actual-default-capability')


def require_owned_capability(exp):
    value=_bound_manifest();modern_component_metadata(verify_hashes=True)
    prior=exp.stage;exp.stage='modern-TLS-default-capabilities'
    raw=exp.run('modern-TLS-default-capabilities',[MODERN_PROBE,'-I','-B','-c',CAPABILITY_CODE],seconds=5,limit=16384)
    try:actual=json.loads(raw)
    except (ValueError,TypeError):raise RuntimeError('modern-TLS-actual-capability-shape') from None
    _require_capability(actual,value)
    modern_component_metadata(verify_hashes=True)
    exp.stage=prior
