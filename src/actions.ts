import type { CompanionActionDefinitions, CompanionInputFieldNumber } from '@companion-module/base'
import type ModuleInstance from './main.js'
import { MAX_CHANNEL, MAX_VALUE } from './constants.js'
import { toDmxValue } from './artnet.js'
import { buildAnimation, parseChannelValues, type LoopOption } from './animation.js'

export type ActionsSchema = {
	set: { options: { channel: number; value: number; duration: number } }
	set_complex: { options: { params: string; duration: number } }
	set_consecutive: { options: { start: number; values: string; duration: number } }
	offset: { options: { channel: number; value: number; duration: number } }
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
	/** 0-based channel index */
	channel: number
	value: number
}

/**
 * Parse a channel number or range, eg `5` or `1-20`
 * @returns the 0-based channel indices, or null if invalid
 */
function parseChannelSpec(spec: string): number[] | null {
	const match = /^(\d+)(?:\s*-\s*(\d+))?$/.exec(spec.trim())
	if (!match) return null

	const start = Number(match[1])
	const end = match[2] === undefined ? start : Number(match[2])
	if (start < 1 || end > MAX_CHANNEL || end < start) return null

	const channels: number[] = []
	for (let ch = start; ch <= end; ch++) channels.push(ch - 1)
	return channels
}

/**
 * Parse groups of `channel,value` separated by semicolons. The channel can be a range, eg `1-20,127`
 * @returns the values to set, or an error describing the first invalid group
 */
function parseComplexParams(str: string): { values: ChannelValue[] } | { error: string } {
	const values: ChannelValue[] = []

	for (const rawGroup of str.split(';')) {
		const group = rawGroup.trim()
		if (group === '') continue // Allow trailing or doubled up separators

		const [channelSpec, valueStr] = group.split(',')
		if (valueStr === undefined) return { error: `Missing value in "${group}"` }

		const channels = parseChannelSpec(channelSpec)
		if (!channels) return { error: `Invalid channel "${channelSpec.trim()}" in "${group}"` }

		const value = Number(valueStr.trim())
		if (valueStr.trim() === '' || !Number.isFinite(value)) return { error: `Invalid value in "${group}"` }

		for (const channel of channels) values.push({ channel, value })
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
				fadeChannels(
					self,
					[[action.options.channel - 1, toNumber(action.options.value)]],
					toNumber(action.options.duration),
				)
			},
		},
		set_complex: {
			name: 'Set Complex Value',
			options: [
				{
					type: 'textinput',
					label: `Channel (Range 1-${MAX_CHANNEL}), Value (Range 0-${MAX_VALUE});`,
					tooltip:
						'Each parameter should be separated by a comma (,) and each group of parameters should be separated by a semicolon (;)',
					description: 'Use a range to set multiple channels to the same value, eg 1-20,127;30,255;',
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

				fadeChannels(
					self,
					result.values.map(({ channel, value }) => [channel, value] as const),
					toNumber(action.options.duration),
				)
			},
		},
		set_consecutive: {
			name: 'Set Consecutive Values',
			description: 'Set a run of channels, starting from the given channel. Useful for fixtures with multiple channels',
			options: [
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

				const start = action.options.start - 1
				fadeChannels(
					self,
					values.map((value, i) => [start + i, value] as const),
					toNumber(action.options.duration),
				)
			},
		},
		offset: {
			name: 'Offset Value',
			options: [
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
				const channel = action.options.channel - 1
				// Bring the channel up to date, so the offset applies to the value right now
				self.engine.update()
				const newval = toDmxValue(self.data[channel] + Number(action.options.value)) // clamp to range

				fadeChannels(self, [[channel, isNaN(newval) ? 0 : newval]], toNumber(action.options.duration))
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
						'A JSON array of steps. "v" maps channel numbers to values, "f" is the fade time (ms) and "w" is the time until the next step starts (ms). ' +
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
				const result = parseChannelValues(self.config.panic_state ?? '')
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
