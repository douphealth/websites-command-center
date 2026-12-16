"""Run with python3 -B test/guard_python.py. No network, writes or real credentials."""
import pathlib
import sys
import time
import unittest
from unittest.mock import Mock
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
from adapters.guard import Guard


class GuardTest(unittest.TestCase):
    def setUp(self):
        self.client = Guard('https://wcc.test', 'aeo', 'mock' * 10)
        self.client.call = Mock(side_effect=[
            dict(ok=True, phase='reserved', fence=1),
            dict(ok=True, fence=1, permission='one-conditional-attempt', leaseUntil=time.time()+120),
            dict(ok=True)])
        self.before = dict(url='https://gearuptofit.com/example/', postId=2, revision='1'*64)
        self.after = {**self.before, 'revision': '2'*64}
        self.options = dict(site='gearuptofit.com', scope='content', record=Mock(),
                            read=Mock(side_effect=[self.before, self.before, self.after]),
                            compare_and_set=Mock(return_value=True), verify=lambda ok, row: row['revision'] if ok else None)

    def test_verified(self):
        result = self.client.conditional(**self.options)
        self.assertEqual(result['proof'], '2'*64)
        self.options['compare_and_set'].assert_called_once()
        self.assertEqual(self.client.call.call_args.kwargs['outcome'], 'verified')

    def test_stale(self):
        self.options['read'] = Mock(side_effect=[self.before, self.after])
        with self.assertRaises(RuntimeError):
            self.client.conditional(**self.options)
        self.options['compare_and_set'].assert_not_called()
        self.assertEqual(self.client.call.call_args.kwargs['outcome'], 'aborted')

    def test_ambiguous(self):
        self.options['compare_and_set'] = Mock(side_effect=TimeoutError)
        with self.assertRaises(TimeoutError):
            self.client.conditional(**self.options)
        self.assertEqual(self.client.call.call_args.kwargs['outcome'], 'uncertain')

    def test_missing_permission(self):
        self.client.call.side_effect = [dict(ok=True, phase='reserved', fence=1), {}]
        with self.assertRaises(RuntimeError):
            self.client.conditional(**self.options)
        self.options['compare_and_set'].assert_not_called()


if __name__ == '__main__':
    unittest.main()
