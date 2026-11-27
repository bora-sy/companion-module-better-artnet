import { z } from 'zod'
import { MAX_CHANNEL, MAX_VALUE } from './constants.js'
import type { Animation, Step } from './engine.js'

export type ParseResult<T> = { ok: true; value: T } | { ok: false; error: string }

/** The maximum number of steps in one animation, to protect against mistakes */
export const MAX_STEPS = 10000

const ChannelKeySchema = z
	.string()
	.refine((key) => /^\d+$/.test(key) && Number(key) >= 1 && Number(key) <= MAX_CHANNEL, {
		message: `Channel must be a whole number in the range 1-${MAX_CHANNEL}`,
	})

const ChannelValuesSchema = z.record(
	ChannelKeySchema,
	z
		.number({ error: 'Value must be a number' })
		.int({ error: 'Value must be a whole number' })
		.min(0, { error: `Value must be in the range 0-${MAX_VALUE}` })
		.max(MAX_VALUE, { error: `Value must be in the range 0-${MAX_VALUE}` }),
)

const TimeSchema = z
	.number({ error: 'Time must be a number of milliseconds' })
	.finite()
	.min(0, { error: 'Time must not be negative' })

/** The object form of a step: {"v": {"1": 255}, "f": 200, "w": 80} */
const ObjectStepSchema = z.strictObject({
	v: ChannelValuesSchema,
	f: TimeSchema.default(0),
	w: TimeSchema.default(0),
})

function formatZodError(error: z.ZodError, prefix: string): string {
	const issue = error.issues[0]
	if (!issue) return `${prefix}: invalid`
	const path = issue.path.map(String).join('.')
	return `${prefix}${path ? `.${path}` : ''}: ${issue.message}`
}

function toChannelValues(values: Record<string, number>): Array<[number, number]> {
	return Object.entries(values).map(([key, value]) => [Number(key) - 1, value])
}

/**
 * Convert one element of the steps array to a step.
 * Other forms of step (eg a compact array form) can be added here
 */
function normalizeStep(raw: unknown, index: number): ParseResult<Step> {
	const prefix = `step[${index}]`

	if (Array.isArray(raw)) {
		return { ok: false, error: `${prefix}: the compact array form of a step is not supported yet` }
	}

	const result = ObjectStepSchema.safeParse(raw)
	if (!result.success) return { ok: false, error: formatZodError(result.error, prefix) }

	return { ok: true, value: { values: toChannelValues(result.data.v), fade: result.data.f, wait: result.data.w } }
}

/**
 * Convert the raw text to a JSON value.
 * Other encodings (eg a `gz:` prefixed base64-gzip string) can be added here
 */
function decode(raw: string): ParseResult<unknown> {
	const text = raw.trim()
	if (text === '') return { ok: false, error: 'No steps given' }

	if (text.startsWith('gz:')) {
		return { ok: false, error: 'gz: compressed steps are not supported yet' }
	}

	try {
		return { ok: true, value: JSON.parse(text) }
	} catch (e) {
		return { ok: false, error: `Invalid JSON: ${e instanceof Error ? e.message : String(e)}` }
	}
}

function parseStepsUncached(raw: string): ParseResult<Step[]> {
	const decoded = decode(raw)
	if (!decoded.ok) return decoded

	const json = decoded.value
	if (!Array.isArray(json)) return { ok: false, error: 'Steps must be a JSON array' }
	if (json.length === 0) return { ok: false, error: 'Steps must contain at least one step' }
	if (json.length > MAX_STEPS) return { ok: false, error: `Too many steps (maximum ${MAX_STEPS})` }

	const steps: Step[] = []
	for (let i = 0; i < json.length; i++) {
		const step = normalizeStep(json[i], i)
		if (!step.ok) return step
		steps.push(step.value)
	}

	return { ok: true, value: steps }
}

/**
 * A small LRU cache of parse results, keyed by the raw string
 */
export class ParseCache<T> {
	readonly #entries = new Map<string, T>()
	readonly #maxSize: number

	constructor(maxSize: number) {
		this.#maxSize = maxSize
	}

	get size(): number {
		return this.#entries.size
	}

	getOrCompute(key: string, compute: (key: string) => T): T {
		const existing = this.#entries.get(key)
		if (existing !== undefined) {
			// Move to the most recently used position
			this.#entries.delete(key)
			this.#entries.set(key, existing)
			return existing
		}

		const value = compute(key)
		this.#entries.set(key, value)
		if (this.#entries.size > this.#maxSize) {
			const oldest = this.#entries.keys().next()
			if (!oldest.done) this.#entries.delete(oldest.value)
		}
		return value
	}
}

const stepsCache = new ParseCache<ParseResult<Step[]>>(64)

/**
 * Parse and validate the steps of an animation. Results are cached by the raw string
 */
export function parseSteps(raw: string): ParseResult<Step[]> {
	return stepsCache.getOrCompute(raw, parseStepsUncached)
}

export type LoopMode = 'none' | 'infinite' | 'count'

/**
 * Build a full animation from the action options
 * @param loopCount the total number of times to play, when the loop mode is `count`
 */
export function buildAnimation(raw: string, name: string, loop: LoopMode, loopCount: number): ParseResult<Animation> {
	const steps = parseSteps(raw)
	if (!steps.ok) return steps

	let plays = 1
	if (loop === 'infinite') {
		plays = Infinity
	} else if (loop === 'count') {
		if (!Number.isInteger(loopCount) || loopCount < 1) {
			return { ok: false, error: 'Loop count must be a whole number of at least 1' }
		}
		plays = loopCount
	}

	if (plays > 1 && steps.value.every((step) => step.wait === 0)) {
		return { ok: false, error: 'A looping animation needs at least one step with a wait time ("w") above 0' }
	}

	return { ok: true, value: { steps: steps.value, name, plays } }
}

const channelValuesCache = new ParseCache<ParseResult<Array<[number, number]>>>(8)

/**
 * Parse a JSON object of channel to value, eg {"1": 255, "5": 0}. An empty string is treated as no channels
 */
export function parseChannelValues(raw: string): ParseResult<Array<[number, number]>> {
	return channelValuesCache.getOrCompute(raw, (text) => {
		if (text.trim() === '') return { ok: true, value: [] }

		const decoded = decode(text)
		if (!decoded.ok) return decoded

		const result = ChannelValuesSchema.safeParse(decoded.value)
		if (!result.success) return { ok: false, error: formatZodError(result.error, 'channels') }

		return { ok: true, value: toChannelValues(result.data) }
	})
}
