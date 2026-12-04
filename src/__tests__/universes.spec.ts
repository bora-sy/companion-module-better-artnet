import { describe, expect, it } from 'vitest'
import { MAX_UNIVERSES, parseUniverseList, UniverseLayout } from '../universes.js'
import { parseComplexParams } from '../actions.js'
import { upgradeMultipleUniverses } from '../upgrades.js'

describe('parseUniverseList', () => {
	it('splits on commas, semicolons and spaces, keeping the order', () => {
		expect(parseUniverseList('1, 0;5  2')).toEqual({ universes: [1, 0, 5, 2], invalid: [] })
	})

	it('expands ranges and drops repeats', () => {
		expect(parseUniverseList('0-2, 1, 4-4')).toEqual({ universes: [0, 1, 2, 4], invalid: [] })
	})

	it('reports what is not a universe', () => {
		expect(parseUniverseList('0, x, -1, 3-1, 32768, 1.5')).toEqual({
			universes: [0],
			invalid: ['x', '-1', '3-1', '32768', '1.5'],
		})
	})

	it('limits the number of universes', () => {
		const result = parseUniverseList('0-30000')
		expect(result.universes).toHaveLength(MAX_UNIVERSES)
		expect(result.invalid).toEqual([`0-30000 (at most ${MAX_UNIVERSES} universes)`])
	})

	it('is empty for an empty field', () => {
		expect(parseUniverseList(' ')).toEqual({ universes: [], invalid: [] })
	})
})

describe('UniverseLayout', () => {
	const layout = new UniverseLayout([7, 2])

	it('places the universes one after the other, the first being the default', () => {
		expect(layout.size).toBe(1024)
		expect(layout.defaultUniverse).toBe(7)
		expect([layout.index(null, 0), layout.index(7, 511), layout.index(2, 0), layout.index(2, 511)]).toEqual([
			0, 511, 512, 1023,
		])
	})

	it('has no index for a universe that is not sent or a channel out of range', () => {
		expect([layout.index(3, 0), layout.index(2, 512), layout.index(2, -1)]).toEqual([undefined, undefined, undefined])
		expect(layout.has(2)).toBe(true)
		expect(layout.has(3)).toBe(false)
	})

	it('compares the universes in order', () => {
		expect(layout.equals(new UniverseLayout([7, 2]))).toBe(true)
		expect(layout.equals(new UniverseLayout([2, 7]))).toBe(false)
		expect(layout.equals(new UniverseLayout([7]))).toBe(false)
	})

	it('keeps the values of each universe still sent when the layout changes', () => {
		const data = new Array<number>(1024).fill(0)
		data[5] = 70 // universe 7
		data[512 + 5] = 20 // universe 2
		const next = UniverseLayout.remap(data, layout, new UniverseLayout([2, 9]))
		expect(next).toHaveLength(1024)
		expect([next[5], next[512 + 5]]).toEqual([20, 0])
	})

	it('needs at least one universe', () => {
		expect(() => new UniverseLayout([])).toThrow()
	})
})

describe('parseComplexParams', () => {
	it('reads a universe before the channel or range', () => {
		expect(parseComplexParams('1,10; 2/3-4,20; 0 / 512,30')).toEqual({
			values: [
				{ universe: null, channel: 0, value: 10 },
				{ universe: 2, channel: 2, value: 20 },
				{ universe: 2, channel: 3, value: 20 },
				{ universe: 0, channel: 511, value: 30 },
			],
		})
	})

	it('rejects a bad universe or channel', () => {
		expect(parseComplexParams('32768/1,1')).toHaveProperty('error')
		expect(parseComplexParams('1/0,1')).toHaveProperty('error')
		expect(parseComplexParams('/1,1')).toHaveProperty('error')
	})
})

describe('upgradeMultipleUniverses', () => {
	function migrationItem(kind: 'actionId' | 'feedbackId', id: string, options: Record<string, unknown>) {
		return { id: `${id}-1`, controlId: 'c', [kind]: id, options } as never
	}

	function run(config: Record<string, unknown> | null) {
		const actions = [
			migrationItem('actionId', 'set', { channel: { isExpression: false, value: 1 } }),
			migrationItem('actionId', 'set_complex', { params: { isExpression: false, value: '1,0' } }),
			migrationItem('actionId', 'set_consecutive', {}),
			migrationItem('actionId', 'offset', { universe: { isExpression: false, value: 9 } }),
			migrationItem('actionId', 'animated_complex', {}),
		]
		const feedbacks = [
			migrationItem('feedbackId', 'channel_value', {}),
			migrationItem('feedbackId', 'anim_playing', {}),
		]
		const result = upgradeMultipleUniverses({} as never, {
			config: config as never,
			secrets: null,
			actions,
			feedbacks,
		})
		return { result, actions, feedbacks }
	}

	it('turns the single universe into the list, and gives it to the channel actions and feedbacks', () => {
		const { result } = run({ host: '10.0.0.1', universe: 4 })
		expect(result.updatedConfig).toEqual({ host: '10.0.0.1', universes: '4' })
		expect(result.updatedActions.map((a) => [a.actionId, a.options.universe])).toEqual([
			['set', { isExpression: false, value: 4 }],
			['set_complex', { isExpression: false, value: 4 }],
			['set_consecutive', { isExpression: false, value: 4 }],
		])
		expect(result.updatedFeedbacks.map((f) => [f.feedbackId, f.options.universe])).toEqual([
			['channel_value', { isExpression: false, value: 4 }],
		])
	})

	it('uses universe 0 without a config, and leaves a config that already has universes', () => {
		const { result } = run(null)
		expect(result.updatedConfig).toBeNull()
		expect(result.updatedActions[0].options.universe).toEqual({ isExpression: false, value: 0 })

		expect(run({ universes: '0, 1' }).result.updatedConfig).toBeNull()
	})
})
