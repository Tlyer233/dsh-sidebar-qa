import { describe, expect, it } from 'vitest'
import { patchSubmitToDirectSteer } from '../src/client/EmbeddedConversation.tsx'

describe('patchSubmitToDirectSteer', () => {
  it('converts queued or default submissions to steer while running', () => {
    const calls: Array<{ mode?: string; source?: string; allowEmpty?: boolean; self: unknown }> = []
    let running = true
    const shell = {
      submit(
        this: unknown,
        mode?: 'queue' | 'steer',
        source?: 'click' | 'enter',
        allowEmpty?: boolean,
      ) {
        calls.push({ mode, source, allowEmpty, self: this })
        return 'ok'
      },
    }

    const restore = patchSubmitToDirectSteer(shell, () => running)

    expect(shell.submit('queue', 'enter')).toBe('ok')
    expect(shell.submit(undefined, 'click')).toBe('ok')
    expect(shell.submit('steer', 'enter')).toBe('ok')
    expect(shell.submit('queue', 'enter', true)).toBe('ok')

    running = false
    expect(shell.submit('queue', 'enter')).toBe('ok')

    expect(calls).toEqual([
      { mode: 'steer', source: 'enter', allowEmpty: undefined, self: shell },
      { mode: 'steer', source: 'click', allowEmpty: undefined, self: shell },
      { mode: 'steer', source: 'enter', allowEmpty: undefined, self: shell },
      { mode: 'queue', source: 'enter', allowEmpty: true, self: shell },
      { mode: 'queue', source: 'enter', allowEmpty: undefined, self: shell },
    ])

    restore()
    running = true
    shell.submit('queue', 'enter')
    expect(calls[calls.length - 1]).toEqual({
      mode: 'queue',
      source: 'enter',
      allowEmpty: undefined,
      self: shell,
    })
  })

  it('does not overwrite submit if another wrapper replaced it later', () => {
    const shell = {
      submit() {},
    }
    const restore = patchSubmitToDirectSteer(shell, () => true)
    const external = () => {}
    shell.submit = external
    restore()
    expect(shell.submit).toBe(external)
  })
})
