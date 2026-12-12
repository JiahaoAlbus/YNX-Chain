import copy
import unittest

from nym_epoch_resample import successor_delay, utc_seconds


class EpochResample(unittest.TestCase):
    def setUp(self):
        self.terminal = dict(firstFailure={'cause': 'directory-original-exit:1'},
                             fixedErrorLabels=['qa-directory-stale-epoch'], capturedEOF=['stderr', 'stdout'],
                             FDClosed=True, remainingOwned=[], cleanupFailure=None, childOutcomeRecordingFailure=None,
                             processes=[dict(exit=1, reaped=True)], freshQAProfileRemainsEmpty=True)
        self.observation = dict(publicEpoch=dict(reason='epoch_id_mismatch_or_missing', basicAbsoluteEpochID=8,
            totalElapsedEpochs=9, currentEpochStartUTC='2026-11-21T07:26:19Z', epochEndUTC='2026-11-21T08:26:19Z',
            nowUTC='2026-11-21T07:28:50Z', refreshedAtUTC='2026-11-21T07:22:28Z'))
        self.now = utc_seconds('2026-11-21T07:28:50Z')

    def test_one_backoff_and_elapsed_backoff(self):
        self.assertEqual(successor_delay(self.terminal, self.observation, self.now, 500), 150)
        self.assertEqual(successor_delay(self.terminal, self.observation, self.now+160, 360), 0)

    def test_actual_rust_nanoseconds_on_system_python(self):
        self.assertEqual(utc_seconds('2026-11-21T07:22:28.916226125Z'),
                         utc_seconds('2026-11-21T07:22:28.916227Z'))

    def test_wrong_or_missing_epoch_is_terminal(self):
        for value in (True, None, 7, 9, 10):
            observation = copy.deepcopy(self.observation)
            observation['publicEpoch']['basicAbsoluteEpochID'] = value
            with self.subTest(value=value), self.assertRaises(ValueError):
                successor_delay(self.terminal, observation, self.now, 500)

    def test_incomplete_or_mutated_profile_never_retries(self):
        for key, value in [('remainingOwned', [12]), ('capturedEOF', ['stdout']), ('freshQAProfileRemainsEmpty', False)]:
            with self.subTest(key=key), self.assertRaises(ValueError):
                successor_delay(dict(self.terminal, **{key:value}), self.observation, self.now, 500)

    def test_global_budget_and_second_successor_are_rejected(self):
        with self.assertRaises(ValueError):
            successor_delay(self.terminal, self.observation, self.now, 360)
        with self.assertRaises(ValueError):
            successor_delay(self.terminal, self.observation, self.now+160, 360, previous_successors=1)


if __name__ == '__main__':
    unittest.main()
