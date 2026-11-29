// Call after the launcher has validated the requested modes and dependencies.
export function readyClientModeArguments({senderMode, inclusionMode, terminalStream, reuseResultSlots, segmentedIntents, pacingMode, pacingModeExplicit}) {
  return [
    ...(senderMode === 'ready-pool' ? ['-sender-mode', senderMode] : []),
    ...(inclusionMode === 'block-scan' ? ['-inclusion-mode', inclusionMode] : []),
    ...(terminalStream ? ['-terminal-stream'] : []),
    ...(reuseResultSlots ? ['-reuse-result-slots'] : []),
    ...(segmentedIntents ? ['-segmented-intents'] : []),
    ...(pacingModeExplicit ? ['-pacing-mode', pacingMode] : []),
  ];
}

// Inputs are already bounded and validated by the launcher. Match the client's
// per-interval nanosecond truncation without multiplying large durations.
export function readyPoolSpanFits(count, rounds, rate, deadlineNs) {
  return Math.trunc(1e9 / rate) < Math.ceil(deadlineNs / (count * rounds - 1));
}
