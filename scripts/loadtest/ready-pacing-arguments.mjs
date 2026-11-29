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
