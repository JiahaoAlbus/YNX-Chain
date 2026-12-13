export const loginFailureReasons = ['BUSY', 'CLOSED', 'ASSOCIATION_REQUIRED', 'ORIGINAL_START_UNKNOWN', 'INVALID_RESPONSE', 'HTTP_REFUSED', 'REDIRECT_REFUSED', 'NO_RESPONSE', 'TLS_FAILED', 'TIMEOUT', 'CANCELLED', 'CALLBACK_REFUSED', 'PERSISTENCE_REFUSED'] as const;
const operations = ['START', 'ORIGINAL', 'CALLBACK', 'REDEEM', 'ACCOUNT_OBSERVE', 'CANCEL', 'LOGIN_WORKER'] as const;
// Keep this closed set in sync with VeilLoginBusinessError. A code explains an
// HTTP refusal only. It never determines account, device or retry eligibility.
const publicErrors = Object.freeze({
  INVALID_LOGIN_REQUEST: 400, INVALID_LOGIN_ASSOCIATION: 400, INVALID_LOGIN_ORIGINAL: 400,
  INVALID_LOGIN_INTENT: 400, REQUEST_REJECTED: 400, LOGIN_ORIGIN_NOT_VERIFIED: 403,
  LOGIN_ASSOCIATION_REQUIRED: 403, NOT_FOUND: 404, METHOD_NOT_ALLOWED: 405,
  LOGIN_ATTEMPT_REQUIRES_RESOLUTION: 409, LOGIN_CALLBACK_NOT_ACCEPTED: 409,
  LOGIN_ACCOUNT_NOT_OBSERVED: 409, LOGIN_BACKEND_NOT_CONFIGURED: 503, M1QA_BOUND_CONSUMER_REQUIRED: 503,
});
type LoginBusinessError = keyof typeof publicErrors;
function matchesError(value: unknown, status: number, operation: string): value is LoginBusinessError {
  if (typeof value !== 'string' || !Object.hasOwn(publicErrors, value) ||
      publicErrors[value as LoginBusinessError] !== status || operation === 'LOGIN_WORKER') return false;
  switch (value) {
    case 'INVALID_LOGIN_INTENT': return operation === 'START';
    case 'LOGIN_CALLBACK_NOT_ACCEPTED': return operation === 'CALLBACK';
    case 'LOGIN_ACCOUNT_NOT_OBSERVED': return operation === 'ACCOUNT_OBSERVE';
    case 'LOGIN_ASSOCIATION_REQUIRED': return operation !== 'START' && operation !== 'ORIGINAL';
    case 'LOGIN_ATTEMPT_REQUIRES_RESOLUTION': return operation !== 'ACCOUNT_OBSERVE' && operation !== 'CALLBACK';
    default: return true;
  }
}
const exceptions = ['TLS_EXCEPTION', 'TIMEOUT_EXCEPTION', 'IO_EXCEPTION', 'EXECUTOR_REJECTED', 'SECURITY_EXCEPTION', 'ARGUMENT_EXCEPTION', 'STATE_EXCEPTION', 'OTHER_EXCEPTION'] as const;
export type LoginFailureDiagnostic = Readonly<{state: 'NOT_RECORDED' | 'CLIENT_REFUSED' | 'EXCEPTION'; operation: typeof operations[number] | 'NONE'; reason: typeof loginFailureReasons[number] | 'NONE'; httpStatus: number; remoteOutcomeUnknown: boolean; exception: typeof exceptions[number] | 'NONE'; businessError?: LoginBusinessError}>;
export function decodeLoginFailureDiagnostic(raw: unknown): LoginFailureDiagnostic {
  const fail = () => { throw Error('INVALID_LOGIN_FAILURE_DIAGNOSTIC'); };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || ![null, Object.prototype].includes(Object.getPrototypeOf(raw))) return fail();
  const f = Object.getOwnPropertyDescriptors(raw), keys = ['state','operation','reason','httpStatus','remoteOutcomeUnknown','exception'];
  const hasError = Object.hasOwn(f, 'businessError');
  if (hasError) keys.push('businessError');
  if (Reflect.ownKeys(f).length !== keys.length || !keys.every(k => Object.hasOwn(f, k) && f[k]?.enumerable && Object.hasOwn(f[k], 'value'))) return fail();
  const state = f.state?.value, operation = f.operation?.value, reason = f.reason?.value, httpStatus = f.httpStatus?.value, remoteOutcomeUnknown = f.remoteOutcomeUnknown?.value, exception = f.exception?.value;
  if (!Number.isInteger(httpStatus) || (httpStatus !== 0 && (httpStatus < 100 || httpStatus > 599)) || typeof remoteOutcomeUnknown !== 'boolean') return fail();
  if (state === 'NOT_RECORDED') { if (operation !== 'NONE' || reason !== 'NONE' || httpStatus !== 0 || remoteOutcomeUnknown || exception !== 'NONE') return fail(); }
  else if (state === 'CLIENT_REFUSED') { if (!operations.includes(operation) || !loginFailureReasons.includes(reason) || exception !== 'NONE') return fail(); }
  else if (state === 'EXCEPTION') { if (operation !== 'LOGIN_WORKER' || reason !== 'NONE' || httpStatus !== 0 || !remoteOutcomeUnknown || !exceptions.includes(exception)) return fail(); }
  else return fail();
  const base = {state, operation, reason, httpStatus, remoteOutcomeUnknown, exception};
  if (!hasError) return Object.freeze(base);
  const businessError: unknown = f.businessError?.value;
  if (state !== 'CLIENT_REFUSED' || reason !== 'HTTP_REFUSED' || !remoteOutcomeUnknown ||
      !matchesError(businessError, httpStatus, operation)) return fail();
  return Object.freeze({...base, businessError});
}
