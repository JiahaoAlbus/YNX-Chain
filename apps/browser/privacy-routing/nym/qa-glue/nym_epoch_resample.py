"""Schedule one whole-directory successor after a proven epoch transition lag."""
import datetime as dt
import math
import re

BACKOFF_SECONDS = 150


def utc_seconds(value):
    if not isinstance(value, str) or len(value) > 80:
        raise ValueError('epoch-public-time-invalid')
    match = re.fullmatch(r'(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,9}))?(?:Z|\+00:00)', value)
    if match is None:
        raise ValueError('epoch-public-time-invalid')
    fraction = match[2] or ''
    result = dt.datetime.fromisoformat(match[1] + '.' + fraction[:6].ljust(6, '0') + '+00:00')
    # Python 3.9 cannot parse the Rust serializer's nanosecond precision. Round
    # upward for scheduling so a fractional remainder cannot start a retry early.
    if any(character != '0' for character in fraction[6:]):
        result += dt.timedelta(microseconds=1)
    if result.utcoffset() != dt.timedelta(0):
        raise ValueError('epoch-public-time-not-UTC')
    return result.timestamp()


def successor_delay(terminal, observation, now, remaining, previous_successors=0):
    """Return a delay only; a new capture still must pass every vendor predicate."""
    if previous_successors != 0 or not math.isfinite(now) or not math.isfinite(remaining):
        raise ValueError('epoch-successor-not-available')
    children = terminal.get('processes')
    if (terminal.get('firstFailure', {}).get('cause') != 'directory-original-exit:1'
            or terminal.get('fixedErrorLabels') != ['qa-directory-stale-epoch']
            or terminal.get('capturedEOF') != ['stderr', 'stdout'] or terminal.get('FDClosed') is not True
            or terminal.get('remainingOwned') != [] or terminal.get('cleanupFailure') is not None
            or terminal.get('childOutcomeRecordingFailure') is not None
            or not isinstance(children, list) or len(children) != 1
            or children[0].get('exit') != 1 or children[0].get('reaped') is not True
            or terminal.get('freshQAProfileRemainsEmpty') is not True):
        raise ValueError('epoch-terminal-not-eligible')
    epoch = observation.get('publicEpoch', {})
    basic, current = epoch.get('basicAbsoluteEpochID'), epoch.get('totalElapsedEpochs')
    if (epoch.get('reason') != 'epoch_id_mismatch_or_missing' or type(basic) is not int
            or type(current) is not int or basic < 0 or current != basic + 1):
        raise ValueError('epoch-not-exact-previous-snapshot')
    start = utc_seconds(epoch.get('currentEpochStartUTC'))
    end = utc_seconds(epoch.get('epochEndUTC'))
    observed = utc_seconds(epoch.get('nowUTC'))
    refreshed = utc_seconds(epoch.get('refreshedAtUTC'))
    if not refreshed < start <= observed <= now or end <= now + 300:
        raise ValueError('epoch-transition-evidence-not-current')
    delay = max(0, observed + BACKOFF_SECONDS - now)
    # Reserve the original directory lease, a usable route stage and cleanup.
    # Passing here never extends the 120s, 110s, or 300s vendor checks.
    if remaining - delay < 120 + 150 + 45 or end <= now + delay + 120 + 300:
        raise ValueError('epoch-successor-budget-insufficient')
    return delay
