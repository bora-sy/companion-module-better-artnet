import { describe, expect, it, vi } from 'vitest'
import { Engine, type Animation, type Clock, type EngineState, type Step } from '../engine.js'

class FakeClock implements Clock {
	time = 0
	intervals = new Map<number, { fn: () => void; ms: number }>()
	#nextHandle = 1

	now(): number {
		return this.time
	}
	setInterval(fn: () => void, ms: number): unknown {
		const handle = this.#nextHandle++
		this.intervals.set(handle, { fn, ms })
		return handle
	}
	clearInterval(handle: unknown): void {
		this.intervals.delete(handle as number)
	}
}

function setup(tickMs = 25, keepaliveMs = 1000) {
	const clock = new FakeClock()
	const data = new Array<number>(512).fill(0)
	const onSend = vi.fn()
	const states: EngineState[] = []
	const engine = new Engine(data, {
		tickMs,
		keepaliveMs,
		onSend,
		onStateChange: (state) => states.push(state),
		clock,
	})

	/** Move to an absolute time, then run a tick */
	const tickAt = (time: number) => {
		clock.time = time
		engine.tick()
	}

	/** Channel value by 1-based channel number */
	const ch = (channel: number) => data[channel - 1]

	return { clock, data, onSend, states, engine, tickAt, ch }
}

/** Build a step from 1-based channel numbers */
function step(values: Record<number, number>, fade = 0, wait = 0): Step {
	return { values: Object.entries(values).map(([k, v]) => [Number(k) - 1, v] as const), fade, wait }
}

function anim(steps: Step[], plays = 1, name = 'test'): Animation {
	return { steps, name, plays }
}

describe('Engine', () => {
	it('fades linearly', () => {
		const { engine, tickAt, ch } = setup()
		engine.play(anim([step({ 1: 200 }, 100)]))

		expect(ch(1)).toBe(0)
		tickAt(25)
		expect(ch(1)).toBe(50)
		tickAt(50)
		expect(ch(1)).toBe(100)
		tickAt(75)
		expect(ch(1)).toBe(150)
		tickAt(100)
		expect(ch(1)).toBe(200)
		expect(engine.isPlaying()).toBe(false)
	})

	it('fades downwards from the current value', () => {
		const { engine, data, tickAt, ch } = setup()
		data[0] = 200
		engine.play(anim([step({ 1: 0 }, 200)]))
		tickAt(50)
		expect(ch(1)).toBe(150)
	})

	it('applies a snap immediately and sends it', () => {
		const { engine, onSend, ch } = setup()
		engine.play(anim([step({ 1: 255, 2: 10 })]))
		expect(ch(1)).toBe(255)
		expect(ch(2)).toBe(10)
		expect(onSend).toHaveBeenCalledTimes(1)
		expect(engine.isPlaying()).toBe(false)
	})

	it('only writes the channels in a step', () => {
		const { engine, data, ch } = setup()
		data[2] = 77
		engine.play(anim([step({ 1: 255 })]))
		expect(ch(3)).toBe(77)
	})

	it('overlaps steps when the wait is shorter than the fade', () => {
		const { engine, tickAt, ch } = setup()
		engine.play(anim([step({ 1: 100 }, 100, 50), step({ 2: 100 }, 100, 0)]))

		tickAt(25)
		expect(ch(1)).toBe(25)
		expect(ch(2)).toBe(0)
		tickAt(50)
		expect(ch(1)).toBe(50)
		expect(ch(2)).toBe(0)
		tickAt(100)
		expect(ch(1)).toBe(100)
		expect(ch(2)).toBe(50)
		tickAt(150)
		expect(ch(2)).toBe(100)
		expect(engine.isPlaying()).toBe(false)
	})

	it('starts steps with a zero wait at the same time', () => {
		const { engine, tickAt, ch } = setup()
		engine.play(anim([step({ 1: 100 }, 100, 0), step({ 2: 200 }, 100, 0)]))
		tickAt(50)
		expect(ch(1)).toBe(50)
		expect(ch(2)).toBe(100)
	})

	it('replaces the running fade when a channel gets a new target', () => {
		const { engine, tickAt, ch } = setup()
		engine.play(anim([step({ 1: 200 }, 200, 100), step({ 1: 0 }, 100, 0)]))

		tickAt(100)
		// Step 1 takes over from the value reached by step 0, not from step 0's target
		expect(ch(1)).toBe(100)
		tickAt(150)
		expect(ch(1)).toBe(50)
		tickAt(200)
		expect(ch(1)).toBe(0)
		tickAt(300)
		expect(ch(1)).toBe(0)
	})

	it('takes over from the value at the scheduled start, even when the tick is late', () => {
		const { engine, tickAt, ch } = setup()
		engine.play(anim([step({ 1: 200 }, 200, 100), step({ 1: 0 }, 100, 0)]))

		// No ticks until well after step 1 was due at 100ms
		tickAt(150)
		// Step 1 starts from 100 (step 0 at 100ms), and is half way through
		expect(ch(1)).toBe(50)
	})

	describe('freeze', () => {
		it('holds channels at their current interpolated values', () => {
			const { engine, onSend, tickAt, ch } = setup()
			engine.play(anim([step({ 1: 200, 2: 100 }, 200)]))
			tickAt(50)
			expect(ch(1)).toBe(50)

			const sends = onSend.mock.calls.length
			engine.freeze()
			expect(onSend.mock.calls.length).toBe(sends + 1)
			expect(engine.isPlaying()).toBe(false)

			tickAt(150)
			tickAt(300)
			expect(ch(1)).toBe(50)
			expect(ch(2)).toBe(25)
		})

		it('freezes at the exact time it is called, not the last tick', () => {
			const { engine, clock, ch } = setup()
			engine.play(anim([step({ 1: 200 }, 200)]))
			clock.time = 70
			engine.freeze()
			expect(ch(1)).toBe(70)
		})

		it('lets a new fade start from the frozen value', () => {
			const { engine, clock, tickAt, ch } = setup()
			engine.play(anim([step({ 1: 200 }, 200)]))
			clock.time = 100
			engine.freeze()
			expect(ch(1)).toBe(100)

			engine.play(anim([step({ 1: 0 }, 100)]))
			tickAt(150)
			expect(ch(1)).toBe(50)
		})

		it('cancels pending steps', () => {
			const { engine, clock, tickAt, ch } = setup()
			engine.play(anim([step({ 1: 10 }, 0, 100), step({ 1: 20 }, 0, 0)]))
			clock.time = 50
			engine.freeze()
			tickAt(500)
			expect(ch(1)).toBe(10)
		})
	})

	it('stops the running animation when a new one starts, without snapping', () => {
		const { engine, clock, tickAt, ch } = setup()
		engine.play(anim([step({ 1: 200, 2: 200 }, 200, 100), step({ 3: 255 })], 1, 'first'))
		clock.time = 50
		engine.play(anim([step({ 2: 0 }, 100)], 1, 'second'))

		// Channel 1 is frozen where it was, channel 2 fades from there
		expect(ch(1)).toBe(50)
		expect(ch(2)).toBe(50)
		tickAt(100)
		expect(ch(1)).toBe(50)
		expect(ch(2)).toBe(25)
		tickAt(200)
		// The pending step of the first animation never runs
		expect(ch(3)).toBe(0)
	})

	describe('loop', () => {
		it('restarts once the wait of the last step has passed', () => {
			const { engine, tickAt, ch } = setup()
			engine.play(anim([step({ 1: 255 }, 0, 50), step({ 1: 0 }, 0, 50)], Infinity))
			expect(ch(1)).toBe(255)
			tickAt(25)
			expect(ch(1)).toBe(255)
			tickAt(50)
			expect(ch(1)).toBe(0)
			tickAt(99)
			expect(ch(1)).toBe(0)
			tickAt(100)
			expect(ch(1)).toBe(255)
			tickAt(150)
			expect(ch(1)).toBe(0)
			tickAt(10_000)
			expect(ch(1)).toBe(255)
			expect(engine.isPlaying()).toBe(true)
		})

		it('plays a fixed number of times', () => {
			const { engine, tickAt, ch } = setup()
			engine.play(anim([step({ 1: 255 }, 0, 50), step({ 1: 0 }, 0, 50)], 2))
			tickAt(100)
			expect(ch(1)).toBe(255)
			tickAt(150)
			expect(ch(1)).toBe(0)
			tickAt(200)
			expect(ch(1)).toBe(0)
			expect(engine.isPlaying()).toBe(false)
			tickAt(300)
			expect(ch(1)).toBe(0)
		})

		it('keeps fades running across the loop point', () => {
			const { engine, tickAt, ch } = setup()
			// Channel 1 fades for longer than the cycle, channel 2 is set at the start of each cycle
			engine.play(anim([step({ 2: 1 }, 0, 50), step({ 1: 200 }, 200, 50)], 2))
			tickAt(100)
			expect(ch(1)).toBe(50)
			tickAt(150)
			// Second play re-targets channel 1 from its current value
			expect(ch(1)).toBe(100)
			tickAt(250)
			expect(ch(1)).toBe(150)
		})

		it('never repeats a cycle with no waits', () => {
			const { engine, ch } = setup()
			engine.play(anim([step({ 1: 255 }), step({ 1: 0 })], Infinity))
			expect(ch(1)).toBe(0)
			expect(engine.isPlaying()).toBe(false)
		})

		it('keeps the last values when it finishes', () => {
			const { engine, tickAt, ch } = setup()
			engine.play(anim([step({ 1: 255 }, 0, 50), step({ 1: 30 }, 100, 0)]))
			tickAt(150)
			tickAt(5000)
			expect(ch(1)).toBe(30)
		})
	})

	describe('absolute timing', () => {
		it('does not drift with irregular ticks', () => {
			const { engine, tickAt, ch } = setup()
			const steps: Step[] = []
			for (let i = 0; i < 100; i++) steps.push(step({ 1: i }, 0, 10))
			engine.play(anim(steps))

			const jitter = [7, 13, 31, 2, 19, 26]
			let time = 0
			let i = 0
			while (time < 500) {
				time += jitter[i++ % jitter.length]
				tickAt(time)
				// Step n starts at exactly n * 10ms, regardless of when the ticks happened
				expect(ch(1)).toBe(Math.min(99, Math.floor(time / 10)))
			}
		})

		it('computes fade progress from the scheduled start, not the tick that started it', () => {
			const { engine, tickAt, ch } = setup()
			engine.play(anim([step({}, 0, 30), step({ 1: 100 }, 100, 0)]))
			tickAt(80)
			expect(ch(1)).toBe(50)
		})

		it('keeps loops in time over many cycles', () => {
			const { engine, tickAt, ch } = setup()
			engine.play(anim([step({ 1: 1 }, 0, 33), step({ 1: 2 }, 0, 33), step({ 1: 3 }, 0, 34)], Infinity))
			let time = 0
			while (time < 100_000) {
				time += 41 // Not a divisor of the cycle
				tickAt(time)
				const pos = time % 100
				expect(ch(1)).toBe(pos < 33 ? 1 : pos < 66 ? 2 : 3)
			}
		})
	})

	describe('standalone steps', () => {
		it('lets fades on different channels run together', () => {
			const { engine, clock, tickAt, ch } = setup()
			engine.playStandalone(step({ 1: 200 }, 200))
			clock.time = 100
			engine.playStandalone(step({ 2: 200 }, 200))
			tickAt(200)
			expect(ch(1)).toBe(200)
			expect(ch(2)).toBe(100)
			tickAt(300)
			expect(ch(2)).toBe(200)
			expect(engine.isPlaying()).toBe(false)
		})

		it('replaces a fade on the same channel', () => {
			const { engine, clock, tickAt, ch } = setup()
			engine.playStandalone(step({ 1: 200 }, 200))
			clock.time = 100
			engine.playStandalone(step({ 1: 0 }, 100))
			tickAt(150)
			expect(ch(1)).toBe(50)
		})

		it('stops a running animation', () => {
			const { engine, clock, tickAt, ch } = setup()
			engine.play(anim([step({ 1: 200 }, 200, 100), step({ 3: 255 })]))
			clock.time = 50
			engine.playStandalone(step({ 2: 100 }))
			tickAt(300)
			expect(ch(1)).toBe(50)
			expect(ch(2)).toBe(100)
			expect(ch(3)).toBe(0)
		})

		it('is stopped by an animation', () => {
			const { engine, clock, tickAt, ch } = setup()
			engine.playStandalone(step({ 1: 200 }, 200))
			clock.time = 50
			engine.play(anim([step({ 2: 100 })]))
			tickAt(300)
			expect(ch(1)).toBe(50)
		})

		it('clamps values to the dmx range and ignores invalid channels and values', () => {
			const { engine, data, ch } = setup()
			engine.playStandalone({
				values: [
					[0, 300],
					[1, -5],
					[2, NaN],
					[600, 10],
				],
				fade: 0,
				wait: 0,
			})
			expect(ch(1)).toBe(255)
			expect(ch(2)).toBe(0)
			expect(ch(3)).toBe(0)
			expect(data.length).toBe(512)
		})
	})

	describe('state', () => {
		it('reports the playing state, name and step', () => {
			const { engine, states, tickAt } = setup()
			engine.play(anim([step({ 1: 1 }, 0, 50), step({ 1: 2 }, 0, 50), step({ 1: 3 }, 0, 50)], 1, 'win'))
			expect(states.at(-1)).toEqual({ playing: true, name: 'win', step: 0 })
			tickAt(50)
			expect(states.at(-1)).toEqual({ playing: true, name: 'win', step: 1 })
			tickAt(100)
			expect(states.at(-1)).toEqual({ playing: true, name: 'win', step: 2 })
			tickAt(149)
			expect(states).toHaveLength(3)
			tickAt(150)
			expect(states.at(-1)).toEqual({ playing: false, name: 'win', step: 2 })
		})

		it('reports the last step while wrapping a loop', () => {
			const { engine, states, tickAt } = setup()
			engine.play(anim([step({ 1: 1 }, 0, 50), step({ 1: 2 }, 0, 50)], Infinity, 'loop'))
			tickAt(60)
			expect(engine.state.step).toBe(1)
			tickAt(110)
			expect(engine.state.step).toBe(0)
			expect(states.every((s) => s.playing)).toBe(true)
		})

		it('reports idle after a freeze', () => {
			const { engine, states } = setup()
			engine.play(anim([step({ 1: 1 }, 100)], 1, 'x'))
			engine.freeze()
			expect(states.at(-1)).toEqual({ playing: false, name: 'x', step: 0 })
		})
	})

	describe('timer', () => {
		it('sends every tick while playing, and at the keepalive interval when idle', () => {
			const { engine, onSend, tickAt } = setup(25, 1000)
			engine.play(anim([step({ 1: 200 }, 100)]))
			expect(onSend).toHaveBeenCalledTimes(1)
			for (let t = 25; t <= 100; t += 25) tickAt(t)
			expect(onSend).toHaveBeenCalledTimes(5)

			// Idle
			for (let t = 125; t < 1100; t += 25) tickAt(t)
			expect(onSend).toHaveBeenCalledTimes(5)
			tickAt(1100)
			expect(onSend).toHaveBeenCalledTimes(6)
			tickAt(1125)
			expect(onSend).toHaveBeenCalledTimes(6)
			tickAt(2100)
			expect(onSend).toHaveBeenCalledTimes(7)
		})

		it('runs the tick on the configured interval and clears it on destroy', () => {
			const { engine, clock } = setup(25)
			engine.start()
			expect([...clock.intervals.values()].map((i) => i.ms)).toEqual([25])
			engine.setTiming(10, 500)
			expect([...clock.intervals.values()].map((i) => i.ms)).toEqual([10])
			engine.destroy()
			expect(clock.intervals.size).toBe(0)
		})

		it('ticks through the timer callback', () => {
			const { engine, clock, ch } = setup(25)
			engine.start()
			engine.play(anim([step({ 1: 200 }, 100)]))
			clock.time = 50
			for (const { fn } of clock.intervals.values()) fn()
			expect(ch(1)).toBe(100)
		})
	})
})
