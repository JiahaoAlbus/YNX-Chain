import json
import unittest
from recovery_observation import PREFIX,public_recovery

RUN='qa-dir-'+'1'*32
FRAME={'schema':'YNX_NYM_QA_BODY_FAILURE_V1','runID':RUN,'resource':'basic','page':0,
       'reason':'qa-directory-body-idle','expectedBodyBytes':None,'receivedBodyBytes':27390,
       'sessionBodyBytes':27390,'nonemptyChunks':7}
def line(frame):return PREFIX+json.dumps(frame).encode()+b'\n'
class ObservationTests(unittest.TestCase):
    def test_exact_first_attempt_is_diagnostic_only(self):
        result=public_recovery(line(FRAME),RUN,terminal_capture_complete=True)
        self.assertEqual(result['firstBodyAttempt']['receivedBodyBytes'],27390)
        self.assertFalse(result['retryCompletionProven'])
    def test_incomplete_or_duplicate_capture_cannot_supply_data(self):
        self.assertIsNone(public_recovery(line(FRAME),RUN,terminal_capture_complete=False))
        self.assertIsNone(public_recovery(line(FRAME)*2,RUN,terminal_capture_complete=True))
        self.assertIsNone(public_recovery(line(FRAME)[:-1],RUN,terminal_capture_complete=True))
    def test_wrong_nonce_or_fatal_failure_cannot_be_recovery(self):
        self.assertIsNone(public_recovery(line(FRAME),RUN+'1',terminal_capture_complete=True))
        self.assertIsNone(public_recovery(line(dict(FRAME,reason='qa-directory-expired')),RUN,terminal_capture_complete=True))
    def test_bounds_and_duplicate_fields_remain_denied(self):
        self.assertIsNone(public_recovery(line(dict(FRAME,receivedBodyBytes=4194305)),RUN,terminal_capture_complete=True))
        bad=PREFIX+json.dumps(FRAME).encode()[:-1]+b',"page":1}\n'
        self.assertIsNone(public_recovery(bad,RUN,terminal_capture_complete=True))
if __name__=='__main__':unittest.main()
