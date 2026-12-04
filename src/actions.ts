import type { CompanionActionDefinitions, CompanionInputFieldNumber } from '@companion-module/base'
import type ModuleInstance from './main.js'
import { MAX_CHANNEL, MAX_UNIVERSE, MAX_VALUE } from './constants.js'
import { toDmxValue } from './artnet.js'
import { buildAnimation, parseChannelValues, resolveValues, type LoopOption } from './animation.js'

export type ActionsSchema = {
	set: { options: { universe: number; channel: number; value: number; duration: number } }
	set_complex: { options: { universe: number; params: string; duration: number } }
	set_consecutive: { options: { universe: number; start: number; values: string; duration: number } }
	offset: { options: { universe: number; channel: number; value: number; duration: number } }
	animated_complex: { options: { steps: string; name: string; loop: LoopOption; loop_count: number } }
	stop: { options: { mode: 'freeze' | 'fade_out'; duration: number } }
	panic: { options: Record<string, never> }
}

/** Convert a value to a number, falling back to 0 when it is not a valid number */
function toNumber(value: unknown): number {
	const num = Number(value)
	return isNaN(num) ? 0 : num
}

function channelField<TKey extends string>(id: TKey, label: string): CompanionInputFieldNumber<TKey> {
	return {
		type: 'number',
		label: `${label} (Range 1-${MAX_CHANNEL})`,
		id,
		default: 1,
		min: 1,
		max: MAX_CHANNEL,
		step: 1,
		asInteger: true,
	}
}

export const universeField: CompanionInputFieldNumber<'universe'> = {
	type: 'number',
	label: `Universe (Range 0-${MAX_UNIVERSE})`,
	id: 'universe',
	tooltip: 'One of the universes in the connection config',
	default: 0,
	min: 0,
	max: MAX_UNIVERSE,
	step: 1,
	asInteger: true,
}

/**
 * The value of a universe option. Falls back to the default universe of the connection
 * for an action or feedback saved before it had the option
 */
export function universeOption(self: ModuleInstance, value: unknown): number {
	const num = Number(value)
	return value === undefined || value === null || value === '' || !Number.isInteger(num)
		? self.layout.defaultUniverse
		: num
}

/**
 * The index of a channel in the channel data, logging an error when the universe is not sent
 * @param channel 0-based channel in the universe
 */
function channelIndex(self: ModuleInstance, actionName: string, universe: number, channel: number): number | undefined {
	const index = self.layout.index(universe, channel)
	if (index === undefined) {
		const reason = self.layout.has(universe) ? `Invalid channel ${channel + 1}` : self.layout.notSentError(universe)
		self.log('error', `${reason}, in the "${actionName}" action`)
	}
	return index
}

const durationField: CompanionInputFieldNumber<'duration'> = {
	type: 'number',
	label: `Fade time (ms)`,
	id: 'duration',
	default: 0,
	min: 0,
	max: Number.MAX_SAFE_INTEGER,
	step: 1,
	clampValues: true,
}

interface ChannelValue {
	/** The universe, or null for the universe of the action */
	universe: number | null
	/** 0-based channel in the universe */
	channel: number
	value: number
}

/**
 * Parse a channel number or range, optionally with a universe, eg `5`, `1-20` or `1/1-20`
 * @returns the universe (null when not given) and the 0-based channels, or null if invalid
 */
function parseChannelSpec(spec: string): { universe: number | null; channels: number[] } | null {
	const match = /^(?:(\d+)\s*\/\s*)?(\d+)(?:\s*-\s*(\d+))?$/.exec(spec.trim())
	if (!match) return null

	const universe = match[1] === undefined ? null : Number(match[1])
	const start = Number(match[2])
	const end = match[3] === undefined ? start : Number(match[3])
	if (start < 1 || end > MAX_CHANNEL || end < start) return null
	if (universe !== null && universe > MAX_UNIVERSE) return null

	const channels: number[] = []
	for (let ch = start; ch <= end; ch++) channels.push(ch - 1)
	return { universe, channels }
}

/**
 * Parse groups of `channel,value` separated by semicolons. The channel can be a range, eg `1-20,127`,
 * and can name its universe, eg `1/1-20,127`
 * @returns the values to set, or an error describing the first invalid group
 */
export function parseComplexParams(str: string): { values: ChannelValue[] } | { error: string } {
	const values: ChannelValue[] = []

	for (const rawGroup of str.split(';')) {
		const group = rawGroup.trim()
		if (group === '') continue // Allow trailing or doubled up separators

		const [channelSpec, valueStr] = group.split(',')
		if (valueStr === undefined) return { error: `Missing value in "${group}"` }

		const spec = parseChannelSpec(channelSpec)
		if (!spec) return { error: `Invalid channel "${channelSpec.trim()}" in "${group}"` }

		const value = Number(valueStr.trim())
		if (valueStr.trim() === '' || !Number.isFinite(value)) return { error: `Invalid value in "${group}"` }

		for (const channel of spec.channels) values.push({ universe: spec.universe, channel, value })
	}

	return { values }
}

/**
 * Parse a list of values, separated by commas
 * @returns the values, or null if any of them are not a finite number
 */
function parseValueList(str: string): number[] | null {
	const values: number[] = []
	for (const part of str.replace(/,+\s*$/, '').split(',')) {
		const value = Number(part.trim())
		if (part.trim() === '' || !Number.isFinite(value)) return null
		values.push(value)
	}
	return values
}

/**
 * Run a single step through the engine. Like the other basic actions, this stops a running animation
 */
function fadeChannels(self: ModuleInstance, values: Array<readonly [number, number]>, duration: number): void {
	self.engine.playStandalone({ values, fade: duration, wait: 0 })
}

export function GetActionDefinitions(self: ModuleInstance): CompanionActionDefinitions<ActionsSchema> {
	return {
		set: {
			name: 'Set Value',
			options: [
				universeField,
				channelField('channel', 'Channel'),
				{
					type: 'number',
					label: `Value (Range 0-${MAX_VALUE})`,
					id: 'value',
					default: 0,
					min: 0,
					max: MAX_VALUE,
					step: 1,
					clampValues: true,
				},
				durationField,
			],
			callback: (action) => {
				const universe = universeOption(self, action.options.universe)
				const index = channelIndex(self, 'Set Value', universe, action.options.channel - 1)
				if (index === undefined) return

				fadeChannels(self, [[index, toNumber(action.options.value)]], toNumber(action.options.duration))
			},
		},
		set_complex: {
			name: 'Set Complex Value',
			options: [
				{
					...universeField,
					tooltip: 'The universe of channels written without one. One of the universes in the connection config',
				},
				{
					type: 'textinput',
					label: `Channel (Range 1-${MAX_CHANNEL}), Value (Range 0-${MAX_VALUE});`,
					tooltip:
						'Each parameter should be separated by a comma (,) and each group of parameters should be separated by a semicolon (;). ' +
						'Write a channel as universe/channel to use another universe, eg 1/5,255;',
					description: 'Use a range to set multiple channels to the same value, eg 1-20,127;30,255;1/1-20,0;',
					id: 'params',
					default: '1,0;',
					useVariables: true,
				},
				durationField,
			],
			callback: (action) => {
				// Variables in this textinput field are parsed by Companion before the callback is called
				const result = parseComplexParams(String(action.options.params ?? ''))
				if ('error' in result) {
					self.log('error', `Invalid parameters in the "Set Complex Value" action: ${result.error}`)
					return
				}

				const actionUniverse = universeOption(self, action.options.universe)
				const values: Array<readonly [number, number]> = []
				for (const { universe, channel, value } of result.values) {
					const index = channelIndex(self, 'Set Complex Value', universe ?? actionUniverse, channel)
					if (index === undefined) return
					values.push([index, value])
				}

				fadeChannels(self, values, toNumber(action.options.duration))
			},
		},
		set_consecutive: {
			name: 'Set Consecutive Values',
			description: 'Set a run of channels, starting from the given channel. Useful for fixtures with multiple channels',
			options: [
				universeField,
				channelField('start', 'Start channel'),
				{
					type: 'textinput',
					label: `Values (Range 0-${MAX_VALUE})`,
					tooltip: 'Each value should be separated by a comma (,). The first value is set on the start channel',
					description: 'eg 255,100,0 sets the start channel to 255, the next channel to 100 and the one after to 0',
					id: 'values',
					default: '0',
					useVariables: true,
				},
				durationField,
			],
			callback: (action) => {
				// Variables in this textinput field are parsed by Companion before the callback is called
				const values = parseValueList(String(action.options.values ?? ''))
				if (!values) {
					self.log(
						'error',
						'One or more of your values are set incorrectly in the "Set Consecutive Values" action: ' +
							action.options.values,
					)
					return
				}

				const universe = universeOption(self, action.options.universe)
				const start = action.options.start - 1
				if (channelIndex(self, 'Set Consecutive Values', universe, start) === undefined) return

				// Values past the end of the universe are dropped, rather than running into the next universe
				const channels: Array<readonly [number, number]> = []
				values.forEach((value, i) => {
					const index = self.layout.index(universe, start + i)
					if (index !== undefined) channels.push([index, value])
				})

				fadeChannels(self, channels, toNumber(action.options.duration))
			},
		},
		offset: {
			name: 'Offset Value',
			options: [
				universeField,
				channelField('channel', 'Channel'),
				{
					type: 'number',
					label: `Value change`,
					id: 'value',
					default: 1,
					min: -MAX_VALUE,
					max: MAX_VALUE,
					step: 1,
					clampValues: true,
				},
				durationField,
			],
			callback: (action) => {
				const universe = universeOption(self, action.options.universe)
				const index = channelIndex(self, 'Offset Value', universe, action.options.channel - 1)
				if (index === undefined) return

				// Bring the channel up to date, so the offset applies to the value right now
				self.engine.update()
				const newval = toDmxValue(self.data[index] + Number(action.options.value)) // clamp to range

				fadeChannels(self, [[index, isNaN(newval) ? 0 : newval]], toNumber(action.options.duration))
			},
		},
		animated_complex: {
			name: 'Play Animation',
			description: 'Play a sequence of steps. This stops any animation or fade which is already running',
			options: [
				{
					type: 'textinput',
					label: 'Steps (JSON)',
					id: 'steps',
					tooltip:
						'A JSON array of steps. "v" maps channels to values, "f" is the fade time (ms) and "w" is the time until the next step starts (ms). ' +
						'A channel is a number in the default universe, or universe/channel such as "1/5". ' +
						'The array can also be wrapped with a loop: {"loop": "count", "loop_count": 3, "steps": [...]}',
					description: 'eg [{"v": {"1": 255, "5": 255}, "f": 200, "w": 80}, {"v": {"1": 0}, "f": 400, "w": 0}]',
					default: '[{"v": {"1": 255}, "f": 500, "w": 500}, {"v": {"1": 0}, "f": 500, "w": 500}]',
					useVariables: true,
					multiline: true,
				},
				{
					type: 'textinput',
					label: 'Name (optional)',
					id: 'name',
					tooltip:
						'Shown in the anim_name variable, and can be matched by the "Animation playing" feedback. When empty, the name given in the steps text ({"name": ..., "steps": [...]}) is used',
					default: '',
					useVariables: true,
				},
				{
					type: 'dropdown',
					label: 'Loop',
					id: 'loop',
					tooltip:
						'"From the steps" uses the loop given in the steps text ({"loop": ..., "steps": [...]}), and plays once when the steps are a plain array',
					default: 'steps',
					choices: [
						{ id: 'steps', label: 'From the steps' },
						{ id: 'none', label: 'No loop' },
						{ id: 'infinite', label: 'Loop forever' },
						{ id: 'count', label: 'Loop a number of times' },
					],
					disableAutoExpression: true,
				},
				{
					type: 'number',
					label: 'Number of plays',
					id: 'loop_count',
					tooltip: 'The total number of times to play the steps',
					default: 2,
					min: 1,
					max: Number.MAX_SAFE_INTEGER,
					step: 1,
					asInteger: true,
					isVisibleExpression: `$(options:loop) == 'count'`,
				},
			],
			callback: (action) => {
				// Variables in these textinput fields are parsed by Companion before the callback is called
				const result = buildAnimation(
					String(action.options.steps ?? ''),
					String(action.options.name ?? '').trim(),
					action.options.loop,
					toNumber(action.options.loop_count),
					self.layout,
				)
				if (!result.ok) {
					// Never play part of an invalid animation
					self.reportError(`Invalid steps in the "Play Animation" action: ${result.error}`)
					return
				}

				self.clearError()
				self.engine.play(result.value)
			},
		},
		stop: {
			name: 'Stop Animation',
			description: 'Stop the running animation and any fades',
			options: [
				{
					type: 'dropdown',
					label: 'Mode',
					id: 'mode',
					default: 'freeze',
					choices: [
						{ id: 'freeze', label: 'Freeze at the current values' },
						{ id: 'fade_out', label: 'Fade all channels to 0' },
					],
					disableAutoExpression: true,
				},
				{
					...durationField,
					label: 'Fade out time (ms)',
					default: 1000,
					isVisibleExpression: `$(options:mode) == 'fade_out'`,
				},
			],
			callback: (action) => {
				if (action.options.mode === 'fade_out') {
					const values = self.data.map((_value, channel) => [channel, 0] as const)
					self.engine.play({
						steps: [{ values, fade: toNumber(action.options.duration), wait: 0 }],
						name: 'fade_out',
						plays: 1,
					})
				} else {
					self.engine.freeze()
				}
			},
		},
		panic: {
			name: 'Panic',
			description: 'Stop the running animation and instantly apply the panic state from the connection config',
			options: [],
			callback: () => {
				const parsed = parseChannelValues(self.config.panic_state ?? '')
				const result = parsed.ok ? resolveValues(parsed.value, self.layout) : parsed
				if (!result.ok) {
					// Still stop, so that nothing keeps changing
					self.engine.freeze()
					self.reportError(`Invalid panic state in the connection config: ${result.error}`)
					return
				}

				self.engine.play({ steps: [{ values: result.value, fade: 0, wait: 0 }], name: 'panic', plays: 1 })
			},
		},
	}
}
