/**
 * Surface-range selection for layered compaction.
 *
 * The whole selected range is replaced by one checkpoint, while recent real
 * user turns stay verbatim. Count turn openers, not steering during a turn.
 */

export function isRealUserEvent(event, inboxClaims, wakingIds) {
  if (event?.type !== 'user/message') return false
  const claim = inboxClaims?.get(event.data?.id)
  if (claim !== undefined) return claim === 'next-turn'
  // Older logs and direct appends may not record an inbox claim.
  const kind = event.data?.source?.kind
  if (kind === 'user') return true
  // selectSurfaceRange is public; older callers provide only next-turn IDs.
  if (wakingIds !== undefined) return wakingIds.has(event.data?.id)
  return inboxClaims === undefined && (kind === 'goal' || kind === 'schedule')
}

/**
 * @param {object} input
 * @param {readonly *[]} input.nodes current surface seqs
 * @param {(seq: *) => object | undefined} input.eventAt
 * @param {(seq: *) => boolean} input.balancedBefore
 * @param {(seq: *) => boolean} input.balancedAfter
 * @param {number} input.retainTurns number of latest real user turns to keep
 * @param {ReadonlyMap<string, 'next-turn' | 'next-step'>} [input.inboxClaims] effective delivery by message id
 * @param {ReadonlySet<string>} [input.wakingIds] legacy turn opener IDs
 */
export function selectSurfaceRange(input) {
  const { nodes, eventAt, balancedBefore, balancedAfter, retainTurns, inboxClaims } = input
  if (!nodes.length) return null
  const firstEvent = eventAt(nodes[0])
  if (!firstEvent) return null
  const firstIdx = firstEvent.type === 'system/message' ? 1 : 0
  if (firstIdx >= nodes.length) return null

  const userIndices = []
  for (let index = firstIdx; index < nodes.length; index += 1) {
    if (isRealUserEvent(eventAt(nodes[index]), inboxClaims, input.wakingIds)) userIndices.push(index)
  }

  const keep = Number.isFinite(retainTurns) ? Math.max(0, Math.floor(retainTurns)) : 0
  let retainStartIdx = nodes.length
  if (keep > 0 && userIndices.length > 0) {
    retainStartIdx = userIndices[Math.max(0, userIndices.length - keep)]
  }

  let startIdx = firstIdx
  let endIdx = retainStartIdx - 1
  if (endIdx < startIdx) return null

  while (endIdx >= startIdx && !balancedAfter(nodes[endIdx])) endIdx -= 1
  while (startIdx <= endIdx && !balancedBefore(nodes[startIdx])) startIdx += 1
  if (endIdx < startIdx) return null

  return {
    start: nodes[startIdx],
    end: nodes[endIdx],
    startIdx,
    endIdx,
  }
}

/**
 * Stock-style token-bounded recent tail. Used only as a fallback when a whole
 * user turn is too large to fit the normal turn-retention policy.
 */
export function selectTokenSurfaceRange(input) {
  const { nodes, tokens, eventAt, balancedBefore, balancedAfter, retainTokens } = input
  if (!nodes.length) return null
  const firstEvent = eventAt(nodes[0])
  if (!firstEvent) return null
  const firstIdx = firstEvent.type === 'system/message' ? 1 : 0
  if (firstIdx >= nodes.length) return null

  const budget = Number.isFinite(retainTokens) ? Math.max(0, retainTokens) : 0
  let accumulated = 0
  let keepFromIdx = nodes.length
  for (let index = nodes.length - 1; index >= 0; index -= 1) {
    accumulated += tokens[index] ?? 0
    keepFromIdx = index
    if (accumulated >= budget) break
  }
  if (keepFromIdx <= firstIdx) return null
  while (keepFromIdx > firstIdx && !balancedBefore(nodes[keepFromIdx])) keepFromIdx -= 1
  if (keepFromIdx <= firstIdx) return null
  let endIdx = keepFromIdx - 1
  while (endIdx >= firstIdx && !balancedAfter(nodes[endIdx])) endIdx -= 1
  if (endIdx < firstIdx) return null
  return {
    start: nodes[firstIdx],
    end: nodes[endIdx],
    startIdx: firstIdx,
    endIdx,
  }
}
