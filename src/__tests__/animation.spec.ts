import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { buildAnimation, parseChannelValues, parseSteps, ParseCache } from '../animation.js'

function expectError(result: { ok: boolean; error?: string }, match: RegExp) {
	expect(result.ok).toBe(false)
	if (!result.ok) expect(result.error).toMatch(match)
}

describe('parseSteps', () => {
	it('parses the object form of steps', () => {
		const result = parseSteps('[{"v": {"1": 255, "5": 128}, "f": 200, "w": 80}, {"v": {"512": 0}, "f": 0, "w": 0}]')
		expect(result).toEqual({
			ok: true,
			value: {
				steps: [
					{
						values: [
							[0, 255],
							[4, 128],
						],
						fade: 200,
						wait: 80,
					},
					{ values: [[511, 0]], fade: 0, wait: 0 },
				],
				loop: null,
				name: '',
			},
		})
	})

	it('defaults the fade and wait to 0', () => {
		const result = parseSteps('[{"v": {"1": 10}}]')
		expect(result.ok && result.value.steps[0]).toEqual({ values: [[0, 10]], fade: 0, wait: 0 })
	})

	it('allows surrounding whitespace and newlines', () => {
		expect(parseSteps('\n  [\n {"v": {"1": 1}}\n ]\n').ok).toBe(true)
	})

	it('caches results by the raw string', () => {
		const raw = '[{"v": {"2": 3}, "f": 1, "w": 2}]'
		expect(parseSteps(raw)).toBe(parseSteps(raw))
	})

	it('rejects invalid JSON', () => {
		expectError(parseSteps('[{"v": {"1": 255}'), /^Invalid JSON/)
	})

	it('rejects empty input', () => {
		expectError(parseSteps('   '), /No steps/)
	})

	it('parses steps wrapped with a loop', () => {
		const counted = parseSteps('{"loop": "count", "loop_count": 3, "steps": [{"v": {"1": 1}, "w": 10}]}')
		expect(counted).toEqual({
			ok: true,
			value: { steps: [{ values: [[0, 1]], fade: 0, wait: 10 }], loop: { mode: 'count', count: 3 }, name: '' },
		})

		const named = parseSteps('{"name": " Kırmızı kazandı ", "steps": [{"v": {"1": 1}}]}')
		expect(named.ok && named.value.name).toBe('Kırmızı kazandı')

		const infinite = parseSteps('{"loop": "infinite", "steps": [{"v": {"1": 1}, "w": 10}]}')
		expect(infinite.ok && infinite.value.loop).toEqual({ mode: 'infinite', count: 1 })

		const noLoop = parseSteps('{"steps": [{"v": {"1": 1}}]}')
		expect(noLoop.ok && noLoop.value.loop).toEqual({ mode: 'none', count: 1 })
	})

	it('rejects an invalid wrapped loop', () => {
		expectError(parseSteps('{"loop": "sometimes", "steps": [{"v": {"1": 1}}]}'), /^animation\.loop: Loop must be/)
		expectError(parseSteps('{"loop": "count", "steps": [{"v": {"1": 1}}]}'), /^animation\.loop_count: .*required/)
		expectError(parseSteps('{"loop": "count", "loop_count": 0, "steps": [{"v": {"1": 1}}]}'), /loop_count/)
		expectError(parseSteps('{"loop": "count", "loop_count": 2.5, "steps": [{"v": {"1": 1}}]}'), /loop_count/)
		expectError(parseSteps('{"steps": [{"v": {"1": 1}}], "speed": 2}'), /^animation/)
		expectError(parseSteps('{"steps": [{"v": {"1": 1}}], "name": 5}'), /^animation\.name: Name must be a string/)
	})

	it('validates the steps inside the wrapped form', () => {
		expectError(parseSteps('{"steps": {"v": {"1": 1}}}'), /must be a JSON array/)
		expectError(parseSteps('{"steps": []}'), /at least one step/)
		expectError(parseSteps('{"steps": [{"v": {"1": 999}}]}'), /^step\[0\]\.v/)
	})

	it('rejects anything other than a non-empty array', () => {
		expectError(parseSteps('{"v": {"1": 1}}'), /must be a JSON array, or an object with "steps"/)
		expectError(parseSteps('5'), /must be a JSON array/)
		expectError(parseSteps('[]'), /at least one step/)
	})

	it.each([
		['0', /step\[0\]\.v\.0/],
		['513', /step\[0\]\.v\.513/],
		['1.5', /step\[0\]\.v/],
		['abc', /step\[0\]\.v/],
	])('rejects channel "%s"', (channel, match) => {
		expectError(parseSteps(`[{"v": {"${channel}": 1}}]`), match)
	})

	it.each(['256', '-1', '1.5', '"255"', 'null'])('rejects value %s', (value) => {
		expectError(parseSteps(`[{"v": {"1": ${value}}}]`), /step\[0\]\.v\.1: Value/)
	})

	it('rejects negative or non-numeric times', () => {
		expectError(parseSteps('[{"v": {"1": 1}, "f": -1}]'), /step\[0\]\.f: Time must not be negative/)
		expectError(parseSteps('[{"v": {"1": 1}, "w": "10"}]'), /step\[0\]\.w/)
	})

	it('rejects unknown keys and missing values', () => {
		expectError(parseSteps('[{"v": {"1": 1}, "fade": 100}]'), /step\[0\]/)
		expectError(parseSteps('[{"f": 100}]'), /step\[0\]\.v/)
	})

	it('reports the index of the first invalid step', () => {
		expectError(parseSteps('[{"v": {"1": 1}}, {"v": {"1": 1}}, {"v": {"1": 999}}]'), /^step\[2\]/)
	})

	it('reports the compact form and gzip encoding as not supported yet', () => {
		expectError(parseSteps('[[[1, 255], 200, 80]]'), /compact array form .* not supported yet/)
		expectError(parseSteps('gz:H4sIAAAAAAAAA4uOBQApu0wNAgAAAA=='), /gz: .* not supported yet/)
	})
})

describe('buildAnimation', () => {
	const steps = '[{"v": {"1": 255}, "f": 0, "w": 50}, {"v": {"1": 0}, "f": 0, "w": 50}]'

	it('plays once without a loop', () => {
		const result = buildAnimation(steps, 'win', 'none', 5)
		expect(result.ok && result.value.plays).toBe(1)
		expect(result.ok && result.value.name).toBe('win')
	})

	it('loops forever or a set number of times', () => {
		const infinite = buildAnimation(steps, '', 'infinite', 0)
		expect(infinite.ok && infinite.value.plays).toBe(Infinity)
		const counted = buildAnimation(steps, '', 'count', 3)
		expect(counted.ok && counted.value.plays).toBe(3)
	})

	it('rejects an invalid loop count', () => {
		expectError(buildAnimation(steps, '', 'count', 0), /Loop count/)
		expectError(buildAnimation(steps, '', 'count', 1.5), /Loop count/)
	})

	it('rejects a loop with no waits', () => {
		expectError(buildAnimation('[{"v": {"1": 1}, "f": 100}]', '', 'infinite', 0), /wait time/)
		expect(buildAnimation('[{"v": {"1": 1}, "f": 100}]', '', 'none', 0).ok).toBe(true)
	})

	it('passes on parse errors', () => {
		expectError(buildAnimation('nope', '', 'none', 0), /Invalid JSON/)
	})

	describe('with the loop from the steps', () => {
		const wrap = (loop: string) => `{${loop}"steps": ${steps}}`

		it('uses the loop given in the steps text', () => {
			const counted = buildAnimation(wrap('"loop": "count", "loop_count": 4, '), 'a', 'steps', 99)
			expect(counted.ok && counted.value.plays).toBe(4)
			const infinite = buildAnimation(wrap('"loop": "infinite", '), 'a', 'steps', 99)
			expect(infinite.ok && infinite.value.plays).toBe(Infinity)
			const none = buildAnimation(wrap('"loop": "none", '), 'a', 'steps', 99)
			expect(none.ok && none.value.plays).toBe(1)
		})

		it('plays a plain array once', () => {
			const result = buildAnimation(steps, 'a', 'steps', 99)
			expect(result.ok && result.value.plays).toBe(1)
		})

		it('still requires a wait time to loop', () => {
			expectError(
				buildAnimation('{"loop": "infinite", "steps": [{"v": {"1": 1}, "f": 100}]}', '', 'steps', 0),
				/wait time/,
			)
		})
	})

	it('uses the name from the steps when the action gives none', () => {
		const text = `{"name": "win_red", "steps": ${steps}}`
		const fromSteps = buildAnimation(text, '', 'steps', 0)
		expect(fromSteps.ok && fromSteps.value.name).toBe('win_red')
		const fromAction = buildAnimation(text, 'mine', 'steps', 0)
		expect(fromAction.ok && fromAction.value.name).toBe('mine')
		const plain = buildAnimation(steps, '', 'steps', 0)
		expect(plain.ok && plain.value.name).toBe('')
	})

	it('lets a loop chosen in the action override the loop in the steps', () => {
		const text = `{"loop": "count", "loop_count": 4, "steps": ${steps}}`
		const none = buildAnimation(text, '', 'none', 0)
		expect(none.ok && none.value.plays).toBe(1)
		const infinite = buildAnimation(text, '', 'infinite', 0)
		expect(infinite.ok && infinite.value.plays).toBe(Infinity)
	})
})

describe('parseChannelValues', () => {
	it('parses an object of channel values', () => {
		expect(parseChannelValues('{"1": 255, "20": 0}')).toEqual({
			ok: true,
			value: [
				[0, 255],
				[19, 0],
			],
		})
	})

	it('treats an empty string as no channels', () => {
		expect(parseChannelValues('')).toEqual({ ok: true, value: [] })
	})

	it('rejects invalid input', () => {
		expectError(parseChannelValues('{"1": 300}'), /channels\.1/)
		expectError(parseChannelValues('[1, 2]'), /channels/)
		expectError(parseChannelValues('{'), /Invalid JSON/)
	})
})

describe('HELP.md examples', () => {
	const help = readFileSync(new URL('../../companion/HELP.md', import.meta.url), 'utf8')
	const examples = [...help.matchAll(/```json\n([\s\S]*?)```/g)].map((match) => match[1])

	it('has examples', () => {
		expect(examples.length).toBeGreaterThanOrEqual(4)
	})

	it.each(examples.map((example, i) => [i, example]))('example %i is valid', (_i, example) => {
		expect(parseSteps(example)).toMatchObject({ ok: true })
	})
})

describe('ParseCache', () => {
	it('evicts the least recently used entry', () => {
		const cache = new ParseCache<number>(2)
		let computed = 0
		const compute = () => ++computed
		cache.getOrCompute('a', compute)
		cache.getOrCompute('b', compute)
		cache.getOrCompute('a', compute) // a is now the most recent
		cache.getOrCompute('c', compute) // evicts b
		expect(cache.size).toBe(2)
		expect(cache.getOrCompute('a', compute)).toBe(1)
		expect(cache.getOrCompute('b', compute)).toBe(4)
	})
})
