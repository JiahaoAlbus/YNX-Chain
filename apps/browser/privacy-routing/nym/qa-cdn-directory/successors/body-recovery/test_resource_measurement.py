"""Check the frozen guard's byte measurement and floor boundary, without admission or children."""
import importlib.util
import os
from pathlib import Path
import tempfile
import time
import types
import unittest
from unittest.mock import patch

GUARD=Path('@LOCAL_WORK_VOLUME@/YNX-large-work/coordination-v5-20261031/owners/P05/privacy-routing/nym-qa-cdn-fullfeature-20261108/run_fullfeature_v4.py')
ROOT=None
spec=importlib.util.spec_from_file_location('original_resource_guard',GUARD)
g=importlib.util.module_from_spec(spec);spec.loader.exec_module(g)

class MeasurementControls(unittest.TestCase):
    def test_original_free_uses_available_fragments_at_actual_home_path(self):
        state=types.SimpleNamespace(f_bavail=3,f_frsize=4096,f_bfree=999999,f_bsize=1024)
        with patch.object(g.os,'statvfs',return_value=state) as read:
            self.assertEqual(g.free(g.HOME_VOLUME_PATH),12288)
            read.assert_called_once_with(Path('@LOCAL_HOME@'))

    def monitor(self,home):
        case=Path(tempfile.mkdtemp(dir=ROOT));os.chmod(case,0o700)
        owner=g.Build({'requestedLimitsNotYetGranted':{'aggregateSeconds':1800,'cleanupReserveSeconds':15}},case,time.monotonic())
        owner.baseline={'WDFreeBytes':32*g.GIB,'ownAllocatedSumNotUniquePhysical':0}
        owner.last_disk=time.monotonic()-6  # exercise its normal 5s sample branch without waiting
        with patch.object(g,'processes',return_value={}),patch.object(g,'memory',return_value=50),patch.object(g,'allocation',return_value=0),patch.object(g,'free',side_effect=lambda p:home if p==g.HOME_VOLUME_PATH else 32*g.GIB):
            owner.monitor()
        return owner

    def test_below_original_absolute_floor_stops_even_with_zero_own_growth(self):
        with self.assertRaisesRegex(RuntimeError,'RESOURCE_INTERRUPTED_HOST_FLOOR'):
            self.monitor(2*g.GIB-1)

    def test_exact_original_floor_is_not_off_by_one(self):
        owner=self.monitor(2*g.GIB)
        self.assertEqual(owner.samples[-1]['homeFreeBytes'],2147483648)
        self.assertEqual(owner.samples[-1]['ownAllocatedGrowth'],0)
        self.assertEqual(owner.children,[])

if __name__=='__main__':
    import argparse,json,hashlib
    p=argparse.ArgumentParser();p.add_argument('--out',type=Path,required=True);a=p.parse_args();ROOT=a.out;ROOT.mkdir(mode=0o700)
    r=unittest.TextTestRunner(verbosity=2).run(unittest.defaultTestLoader.loadTestsFromTestCase(MeasurementControls))
    (ROOT/'RESULT.json').write_text(json.dumps({'guardSHA256':hashlib.sha256(GUARD.read_bytes()).hexdigest(),'tests':r.testsRun,'failures':len(r.failures),'errors':len(r.errors),'noChildren':True,'publicRequests':0,'resourceAdmissionGranted':False},indent=2)+'\n')
    raise SystemExit(not r.wasSuccessful())
