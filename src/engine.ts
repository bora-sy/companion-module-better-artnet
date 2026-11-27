import { MAX_VALUE } from './constants.js'

/**
 * Maps the progress of a fade (0-1) to the fraction of the value change to apply (0-1)
 */
export type Easing = (t: number) => number

export const Easings = {
	linear: (t: number): number => t,
} satisfies Record<string, Easing>

export interface Step {
	/** Target values, as [0-based channel, value] pairs */
	values: ReadonlyArray<readonly [channel: number, value: number]>
	/** Fade time (ms). 0 is a snap */
	fade: number
	/** Time from the start of this step to the start of the next step (ms) */
	wait: number
	easing?: Easing
}

export interface Animation {
	steps: readonly Step[]
	/** Only used for variables and feedbacks */
	name: string
	/** Number of times to play the steps. Infinity loops forever */
	plays: number
}

export interface EngineState {
	playing: boolean
	name: string
	/** 0-based index of the step that was started most recently */
	step: number
}

export interface Clock {
	now(): number
	setInterval(fn: () => void, ms: number): unknown
	clearInterval(handle: unknown): void
}

export const SystemClock: Clock = {
	now: () => performance.now(),
	setInterval: (fn, ms) => setInterval(fn, ms),
	clearInterval: (handle) => clearInterval(handle as NodeJS.Timeout),
}

export interface EngineOptions {
	/** Interval between ticks (ms) */
	tickMs: number
	/** Interval between sends while nothing is changing (ms) */
	keepaliveMs: number
	/** Called whenever a frame of data should be transmitted. `changed` is false for keepalive sends */
	onSend: (changed: boolean) => void
	/** Called after the playing state, name or step changes */
	onStateChange?: (state: EngineState) => void
	clock?: Clock
}

interface Fade {
	from: number
	to: number
	start: number
	duration: number
	easing: Easing
}

interface Sequence {
	animation: Animation
	/** Start time of each step, relative to the start of a play */
	offsets: number[]
	/** Total of all waits */
	cycle: number
	/** Start time of the current play */
	playStart: number
	playsDone: number
	nextStep: number
	/** Set once every step of the final play has been started */
	finished: boolean
	/** A sequence of single step changes from the basic actions, which do not stop each other */
	standalone: boolean
}

const IDLE_STATE: EngineState = { playing: false, name: '', step: 0 }

/**
 * The single writer of the channel data.
 * Plays one animation at a time, with timings computed against absolute time so that late ticks do not accumulate drift
 */
export class Engine {
	readonly #data: number[]
	readonly #clock: Clock
	readonly #onSend: (changed: boolean) => void
	readonly #onStateChange: ((state: EngineState) => void) | undefined

	readonly #fades = new Map<number, Fade>()
	#sequence: Sequence | null = null

	#tickMs: number
	#keepaliveMs: number
	#timer: unknown = undefined
	#lastSend = -Infinity
	#lastState: EngineState = IDLE_STATE

	constructor(data: number[], options: EngineOptions) {
		this.#data = data
		this.#clock = options.clock ?? SystemClock
		this.#onSend = options.onSend
		this.#onStateChange = options.onStateChange
		this.#tickMs = options.tickMs
		this.#keepaliveMs = options.keepaliveMs
	}

	get state(): EngineState {
		return this.#lastState
	}

	isPlaying(): boolean {
		return this.#sequence !== null || this.#fades.size > 0
	}

	/** Start the tick timer */
	start(): void {
		this.#stopTimer()
		this.#timer = this.#clock.setInterval(() => this.tick(), this.#tickMs)
	}

	setTiming(tickMs: number, keepaliveMs: number): void {
		this.#tickMs = tickMs
		this.#keepaliveMs = keepaliveMs
		if (this.#timer !== undefined) this.start()
	}

	/** Stop the tick timer. Channel values are left as they are */
	destroy(): void {
		this.freeze()
		this.#stopTimer()
	}

	#stopTimer(): void {
		if (this.#timer !== undefined) {
			this.#clock.clearInterval(this.#timer)
			this.#timer = undefined
		}
	}

	/**
	 * Play an animation, stopping whatever is currently running
	 */
	play(animation: Animation): void {
		const now = this.#clock.now()
		this.#advance(now)
		this.#freezeAt(now)
		this.#sequence = this.#createSequence(animation, now, false)
		this.#runFrame(now)
	}

	/**
	 * Start a single step, as used by the basic actions.
	 * This stops a running animation, but fades started by other basic actions only stop when the same channel is changed
	 */
	playStandalone(step: Step): void {
		const now = this.#clock.now()
		this.#advance(now)
		if (this.#sequence && !this.#sequence.standalone) this.#freezeAt(now)

		// Only the new step is left to start, and it starts now
		this.#sequence = this.#createSequence({ steps: [step], name: '', plays: 1 }, now, true)
		this.#runFrame(now)
	}

	/**
	 * Stop everything, leaving channels at their current values
	 */
	freeze(): void {
		const now = this.#clock.now()
		this.#advance(now)
		this.#freezeAt(now)
		this.#runFrame(now)
	}

	/**
	 * Bring the channel values up to date with the current time, without sending
	 */
	update(): void {
		this.#advance(this.#clock.now())
	}

	/**
	 * Run a tick. Normally called by the timer
	 */
	tick(): void {
		const now = this.#clock.now()
		if (this.isPlaying()) {
			this.#runFrame(now)
		} else if (now - this.#lastSend >= this.#keepaliveMs) {
			this.#send(now, false)
		}
	}

	#runFrame(now: number): void {
		this.#advance(now)
		this.#send(now, true)
		this.#reportState()
	}

	#send(now: number, changed: boolean): void {
		this.#lastSend = now
		this.#onSend(changed)
	}

	#createSequence(animation: Animation, now: number, standalone: boolean): Sequence {
		const offsets: number[] = []
		let cycle = 0
		for (const step of animation.steps) {
			offsets.push(cycle)
			cycle += sanitizeTime(step.wait)
		}

		// Repeating a zero length cycle would never end, so play it once
		const plays = cycle > 0 ? Math.max(1, animation.plays) : 1

		return {
			animation: { ...animation, plays },
			offsets,
			cycle,
			playStart: now,
			playsDone: 0,
			nextStep: 0,
			finished: animation.steps.length === 0,
			standalone,
		}
	}

	#freezeAt(time: number): void {
		this.#evaluate(time)
		this.#fades.clear()
		this.#sequence = null
	}

	/**
	 * Start any steps which are due, then update the channel values to the given time
	 */
	#advance(now: number): void {
		const seq = this.#sequence
		if (seq) {
			const { steps, plays } = seq.animation

			// If far behind (eg the machine was suspended), skip whole plays rather than replaying all of them
			if (!seq.finished && seq.cycle > 0 && now - seq.playStart > seq.cycle * 2) {
				const skip = Math.min(Math.floor((now - seq.playStart) / seq.cycle) - 1, plays - seq.playsDone - 1)
				if (skip > 0) {
					seq.playStart += skip * seq.cycle
					seq.playsDone += skip
				}
			}

			while (!seq.finished) {
				const stepStart = seq.playStart + seq.offsets[seq.nextStep]
				if (stepStart > now) break

				// Bring running fades to the start time of this step, so that it begins from the correct values
				this.#evaluate(stepStart)
				this.#startStep(steps[seq.nextStep], stepStart)
				seq.nextStep++

				if (seq.nextStep >= steps.length) {
					seq.playsDone++
					if (seq.playsDone < plays) {
						seq.playStart += seq.cycle
						seq.nextStep = 0
					} else {
						seq.finished = true
					}
				}
			}
		}

		this.#evaluate(now)

		// The animation is over once all steps have started, all fades are complete and the final wait has passed
		if (seq && seq.finished && this.#fades.size === 0 && now >= seq.playStart + seq.cycle) {
			this.#sequence = null
		}
	}

	#startStep(step: Step, startTime: number): void {
		const duration = sanitizeTime(step.fade)
		const easing = step.easing ?? Easings.linear

		for (const [channel, rawValue] of step.values) {
			if (this.#data[channel] === undefined) continue // Not a valid channel
			if (!Number.isFinite(rawValue)) continue

			const to = Math.max(0, Math.min(MAX_VALUE, rawValue))
			// A new target replaces any running fade on the channel, starting from its current value
			this.#fades.set(channel, { from: this.#data[channel], to, start: startTime, duration, easing })
		}
	}

	#evaluate(time: number): void {
		for (const [channel, fade] of this.#fades) {
			const progress = fade.duration > 0 ? Math.max(0, Math.min(1, (time - fade.start) / fade.duration)) : 1
			if (progress >= 1) {
				this.#data[channel] = fade.to
				this.#fades.delete(channel)
			} else {
				this.#data[channel] = fade.from + (fade.to - fade.from) * fade.easing(progress)
			}
		}
	}

	#currentState(): EngineState {
		const seq = this.#sequence
		if (seq) {
			return {
				playing: true,
				name: seq.animation.name,
				step: seq.nextStep === 0 && seq.playsDone > 0 ? seq.animation.steps.length - 1 : Math.max(0, seq.nextStep - 1),
			}
		}
		if (this.#fades.size > 0) {
			// Fades from a stopped standalone sequence
			return { playing: true, name: '', step: 0 }
		}
		// Keep the last step and name visible once idle
		return { ...this.#lastState, playing: false }
	}

	#reportState(): void {
		const state = this.#currentState()
		const last = this.#lastState
		if (state.playing !== last.playing || state.name !== last.name || state.step !== last.step) {
			this.#lastState = state
			if (this.#onStateChange) this.#onStateChange(state)
		}
	}
}

function sanitizeTime(ms: number): number {
	return Number.isFinite(ms) && ms > 0 ? ms : 0
}
