import { z } from 'zod'
import { MAX_CHANNEL, MAX_UNIVERSE, MAX_VALUE } from './constants.js'
import type { Animation, Step } from './engine.js'
import type { DmxAddress, UniverseLayout } from './universes.js'

export type ParseResult<T> = { ok: true; value: T } | { ok: false; error: string }

/** The maximum number of steps in one animation, to protect against mistakes */
export const MAX_STEPS = 10000

/** A channel key: `5` for channel 5 of the default universe, or `1/5` for channel 5 of universe 1 */
const CHANNEL_KEY = /^(?:(\d+)\/)?(\d+)$/

/** Parse a channel key that has already been validated */
function toAddress(key: string): DmxAddress {
	const match = CHANNEL_KEY.exec(key)
	if (!match) throw new Error(`Invalid channel key ${key}`)
	return { universe: match[1] === undefined ? null : Number(match[1]), channel: Number(match[2]) - 1 }
}

const ChannelKeySchema = z.string().refine(
	(key) => {
		const match = CHANNEL_KEY.exec(key)
		if (!match) return false
		const channel = Number(match[2])
		return channel >= 1 && channel <= MAX_CHANNEL && (match[1] === undefined || Number(match[1]) <= MAX_UNIVERSE)
	},
	{
		message: `Channel must be a channel number (1-${MAX_CHANNEL}), or a universe and channel such as "1/5" (universe 0-${MAX_UNIVERSE})`,
	},
)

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
	// For a bad key, the issue of the key itself says what is wrong with it
	const message = issue.code === 'invalid_key' ? (issue.issues[0]?.message ?? issue.message) : issue.message
	return `${prefix}${path ? `.${path}` : ''}: ${message}`
}

/** Channel values as written by the user, before they are placed in the universes of the connection */
export type AddressValues = ReadonlyArray<readonly [address: DmxAddress, value: number]>

/** A step as written by the user. See Step for the step the engine plays */
export interface ParsedStep {
	values: AddressValues
	fade: number
	wait: number
}

function toAddressValues(values: Record<string, number>): AddressValues {
	return Object.entries(values).map(([key, value]) => [toAddress(key), value] as const)
}

/**
 * Place channel values in the channel data of the connection
 * @returns the [channel data index, value] pairs, or an error for a universe the connection does not send
 */
export function resolveValues(
	values: AddressValues,
	layout: UniverseLayout,
): ParseResult<Array<readonly [number, number]>> {
	const out: Array<readonly [number, number]> = []
	for (const [address, value] of values) {
		const index = layout.index(address.universe, address.channel)
		if (index === undefined) {
			return { ok: false, error: layout.notSentError(address.universe ?? layout.defaultUniverse) }
		}
		out.push([index, value])
	}
	return { ok: true, value: out }
}

/**
 * Convert one element of the steps array to a step.
 * Other forms of step (eg a compact array form) can be added here
 */
function normalizeStep(raw: unknown, index: number): ParseResult<ParsedStep> {
	const prefix = `step[${index}]`

	if (Array.isArray(raw)) {
		return { ok: false, error: `${prefix}: the compact array form of a step is not supported yet` }
	}

	const result = ObjectStepSchema.safeParse(raw)
	if (!result.success) return { ok: false, error: formatZodError(result.error, prefix) }

	return { ok: true, value: { values: toAddressValues(result.data.v), fade: result.data.f, wait: result.data.w } }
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

export type LoopMode = 'none' | 'infinite' | 'count'

/** How often to play the steps, as given in the steps text */
export interface LoopSpec {
	mode: LoopMode
	/** The total number of plays, used when the mode is `count` */
	count: number
}

/** The parsed steps text: the steps, and the loop and name when the text gives them */
export interface ParsedSteps {
	steps: ParsedStep[]
	loop: LoopSpec | null
	/** The name given in the steps text, or an empty string */
	name: string
}

/** The wrapped form of the steps text: {"name": "win", "loop": "count", "loop_count": 3, "steps": [...]} */
const WrappedStepsSchema = z
	.strictObject({
		steps: z.unknown(),
		name: z.string({ error: 'Name must be a string' }).default(''),
		loop: z
			.enum(['none', 'infinite', 'count'], { error: 'Loop must be "none", "infinite" or "count"' })
			.default('none'),
		loop_count: z
			.number({ error: 'Loop count must be a number' })
			.int({ error: 'Loop count must be a whole number of at least 1' })
			.min(1, { error: 'Loop count must be a whole number of at least 1' })
			.optional(),
	})
	.refine((data) => data.loop !== 'count' || data.loop_count !== undefined, {
		message: 'Loop count is required when the loop is "count"',
		path: ['loop_count'],
	})

function parseStepList(json: unknown): ParseResult<ParsedStep[]> {
	if (!Array.isArray(json)) return { ok: false, error: 'Steps must be a JSON array' }
	if (json.length === 0) return { ok: false, error: 'Steps must contain at least one step' }
	if (json.length > MAX_STEPS) return { ok: false, error: `Too many steps (maximum ${MAX_STEPS})` }

	const steps: ParsedStep[] = []
	for (let i = 0; i < json.length; i++) {
		const step = normalizeStep(json[i], i)
		if (!step.ok) return step
		steps.push(step.value)
	}

	return { ok: true, value: steps }
}

function parseStepsUncached(raw: string): ParseResult<ParsedSteps> {
	const decoded = decode(raw)
	if (!decoded.ok) return decoded

	const json = decoded.value
	if (Array.isArray(json)) {
		const steps = parseStepList(json)
		return steps.ok ? { ok: true, value: { steps: steps.value, loop: null, name: '' } } : steps
	}

	if (typeof json !== 'object' || json === null || !('steps' in json)) {
		return { ok: false, error: 'Steps must be a JSON array, or an object with "steps"' }
	}

	const wrapped = WrappedStepsSchema.safeParse(json)
	if (!wrapped.success) return { ok: false, error: formatZodError(wrapped.error, 'animation') }

	const steps = parseStepList(wrapped.data.steps)
	if (!steps.ok) return steps

	const loop: LoopSpec = { mode: wrapped.data.loop, count: wrapped.data.loop_count ?? 1 }
	return { ok: true, value: { steps: steps.value, loop, name: wrapped.data.name.trim() } }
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

const stepsCache = new ParseCache<ParseResult<ParsedSteps>>(64)

/**
 * Parse and validate the steps text of an animation: either an array of steps,
 * or an object with the steps, a loop and a name. Results are cached by the raw string
 */
export function parseSteps(raw: string): ParseResult<ParsedSteps> {
	return stepsCache.getOrCompute(raw, parseStepsUncached)
}

/** The loop option of the action: a loop mode, or `steps` to use the loop given in the steps text */
export type LoopOption = LoopMode | 'steps'

/** The steps of the last layout each parsed text was placed in, as an animation usually plays many times */
const resolvedCache = new WeakMap<ParsedSteps, { layout: UniverseLayout; result: ParseResult<Step[]> }>()

function resolveSteps(parsed: ParsedSteps, layout: UniverseLayout): ParseResult<Step[]> {
	const cached = resolvedCache.get(parsed)
	if (cached && cached.layout === layout) return cached.result

	let result: ParseResult<Step[]> = { ok: true, value: [] }
	const steps: Step[] = []
	for (let i = 0; i < parsed.steps.length; i++) {
		const { values, fade, wait } = parsed.steps[i]
		const resolved = resolveValues(values, layout)
		if (!resolved.ok) {
			result = { ok: false, error: `step[${i}].v: ${resolved.error}` }
			break
		}
		steps.push({ values: resolved.value, fade, wait })
	}
	if (result.ok) result = { ok: true, value: steps }

	resolvedCache.set(parsed, { layout, result })
	return result
}

/**
 * Build a full animation from the action options
 * @param layout the universes of the connection, which every channel of the steps must be in
 * @param name the name from the action. When empty, the name given in the steps text is used
 * @param loopOption the loop mode. `steps` uses the loop given in the steps text, or plays once when it gives none
 * @param loopCount the total number of times to play, when the loop mode is `count`
 */
export function buildAnimation(
	raw: string,
	name: string,
	loopOption: LoopOption,
	loopCount: number,
	layout: UniverseLayout,
): ParseResult<Animation> {
	const parsed = parseSteps(raw)
	if (!parsed.ok) return parsed

	let loop: LoopMode
	if (loopOption === 'steps') {
		loop = parsed.value.loop?.mode ?? 'none'
		loopCount = parsed.value.loop?.count ?? 1
	} else {
		loop = loopOption
	}

	const resolved = resolveSteps(parsed.value, layout)
	if (!resolved.ok) return resolved
	const steps = resolved.value
	name = name || parsed.value.name
	let plays = 1
	if (loop === 'infinite') {
		plays = Infinity
	} else if (loop === 'count') {
		if (!Number.isInteger(loopCount) || loopCount < 1) {
			return { ok: false, error: 'Loop count must be a whole number of at least 1' }
		}
		plays = loopCount
	}

	if (plays > 1 && steps.every((step) => step.wait === 0)) {
		return { ok: false, error: 'A looping animation needs at least one step with a wait time ("w") above 0' }
	}

	return { ok: true, value: { steps, name, plays } }
}

const channelValuesCache = new ParseCache<ParseResult<AddressValues>>(8)

/**
 * Parse a JSON object of channel to value, eg {"1": 255, "1/5": 0}. An empty string is treated as no channels
 */
export function parseChannelValues(raw: string): ParseResult<AddressValues> {
	return channelValuesCache.getOrCompute(raw, (text) => {
		if (text.trim() === '') return { ok: true, value: [] }

		const decoded = decode(text)
		if (!decoded.ok) return decoded

		const result = ChannelValuesSchema.safeParse(decoded.value)
		if (!result.success) return { ok: false, error: formatZodError(result.error, 'channels') }

		return { ok: true, value: toAddressValues(result.data) }
	})
}
