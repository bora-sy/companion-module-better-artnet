import { MAX_CHANNEL, MAX_UNIVERSE } from './constants.js'

/** The most universes one connection sends, to protect against typing mistakes such as 0-30000 */
export const MAX_UNIVERSES = 16

/**
 * A channel as written by the user: a universe, or null for the default universe of the connection,
 * and a 0-based channel within that universe
 */
export interface DmxAddress {
	universe: number | null
	channel: number
}

/**
 * Parse a list of universes, separated by commas, semicolons or spaces. A range such as `0-3` is allowed
 * @returns the valid universes in the order given, without repeats, and the entries which are not valid
 */
export function parseUniverseList(text: string): { universes: number[]; invalid: string[] } {
	const universes: number[] = []
	const invalid: string[] = []

	for (const part of text.split(/[\s,;]+/)) {
		if (part === '') continue

		const match = /^(\d+)(?:-(\d+))?$/.exec(part)
		const start = match ? Number(match[1]) : NaN
		const end = match?.[2] === undefined ? start : Number(match[2])
		if (!match || end < start || end > MAX_UNIVERSE) {
			invalid.push(part)
			continue
		}

		for (let universe = start; universe <= end; universe++) {
			if (universes.includes(universe)) continue
			if (universes.length >= MAX_UNIVERSES) {
				invalid.push(`${part} (at most ${MAX_UNIVERSES} universes)`)
				break
			}
			universes.push(universe)
		}
	}

	return { universes, invalid }
}

/**
 * Where each universe of the connection lives in the channel data:
 * the universes follow each other, MAX_CHANNEL channels each, in the order of the config
 */
export class UniverseLayout {
	readonly universes: readonly number[]
	readonly #slots: ReadonlyMap<number, number>

	/** @param universes at least one universe. The first one is the default universe */
	constructor(universes: readonly number[]) {
		if (universes.length === 0) throw new Error('A layout needs at least one universe')
		this.universes = [...universes]
		this.#slots = new Map(this.universes.map((universe, slot) => [universe, slot]))
	}

	/** The universe of channels written without one, eg `"5"` rather than `"1/5"` */
	get defaultUniverse(): number {
		return this.universes[0]
	}

	/** The total number of channels */
	get size(): number {
		return this.universes.length * MAX_CHANNEL
	}

	has(universe: number): boolean {
		return this.#slots.has(universe)
	}

	/** The index of the first channel of a universe in the channel data, or undefined when it is not sent */
	offset(universe: number): number | undefined {
		const slot = this.#slots.get(universe)
		return slot === undefined ? undefined : slot * MAX_CHANNEL
	}

	/**
	 * The index of a channel in the channel data
	 * @param universe the universe, or null for the default universe
	 * @param channel 0-based channel in the universe
	 * @returns the index, or undefined when the universe is not sent or the channel is out of range
	 */
	index(universe: number | null, channel: number): number | undefined {
		const offset = this.offset(universe ?? this.defaultUniverse)
		if (offset === undefined || !Number.isInteger(channel) || channel < 0 || channel >= MAX_CHANNEL) return undefined
		return offset + channel
	}

	equals(other: UniverseLayout): boolean {
		return this.universes.length === other.universes.length && this.universes.every((u, i) => u === other.universes[i])
	}

	/** Error text for a universe which is not sent */
	notSentError(universe: number): string {
		return `Universe ${universe} is not one of the universes of the connection (${this.universes.join(', ')})`
	}

	/**
	 * Copy channel values into a new layout, keeping the values of each universe which is in both
	 */
	static remap(data: readonly number[], from: UniverseLayout, to: UniverseLayout): number[] {
		const next = new Array<number>(to.size).fill(0)
		for (const universe of to.universes) {
			const src = from.offset(universe)
			const dst = to.offset(universe)
			if (src === undefined || dst === undefined) continue
			for (let i = 0; i < MAX_CHANNEL; i++) next[dst + i] = data[src + i] ?? 0
		}
		return next
	}
}
