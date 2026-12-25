// Session logs are append-only. Keep the cursor and unfinished inbox/turn
// state together: a scan can stop between insertion, claim and step/start.
const histories = new WeakMap()

export function historyFor(session) {
  let state = histories.get(session)
  if (!state || state.cursor > session.seq) {
    state = {
      cursor: 0, claims: new Map(), queues: { 'next-turn': [], 'next-step': [] },
      openTurn: null, firstStep: undefined,
    }
    histories.set(session, state)
  }
  for (; state.cursor < session.seq; state.cursor++) {
    const event = session.eventAt(state.cursor)
    if (!event) throw new Error(`layered compaction: session seq ${state.cursor} has no event`)
    switch (event.type) {
      case 'session/end-seed': state.latestEndSeedSeq = event.seq; break
      case 'compaction/start': state.unmatchedStart = event.seq; break
      case 'compaction/end': state.unmatchedStart = undefined; break
      case 'assistant/message': {
        const { provider, model } = event.data.message.source
        if (provider && model) state.answeredRoute = { provider, model }
        state.hasToolContinuation = event.data.message.content.some(block => block.type === 'tool-call')
        break
      }
      case 'turn/start':
        state.hasToolContinuation = false
        state.openTurn = event.data.turn
        state.firstStep = { directInput: undefined, hasNextTurn: false }
        break
      case 'turn/end':
        state.hasToolContinuation = false
        state.openTurn = null
        state.firstStep = undefined
        break
      case 'step/start': {
        // steer() can wake an idle Agent without a next-turn claim.
        const first = state.firstStep
        if (first?.directInput !== undefined && !first.hasNextTurn) {
          state.claims.set(first.directInput, 'next-turn')
        }
        state.firstStep = undefined
        break
      }
      case 'agent/inbox/spliced': {
        const { target, start, removedCount = 0, inserted = [], outcome } = event.data
        if (target !== 'next-turn' && target !== 'next-step') break
        const removed = state.queues[target].splice(start, removedCount, ...inserted)
        if (outcome === 'canceled') break
        for (const message of removed) {
          if (typeof message?.id !== 'string') continue
          state.claims.set(message.id, target)
          if (!state.firstStep) continue
          if (target === 'next-turn') state.firstStep.hasNextTurn = true
          else if (message.source?.kind === 'user') state.firstStep.directInput ??= message.id
        }
        break
      }
    }
  }
  return state
}
