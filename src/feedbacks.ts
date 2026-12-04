import type { CompanionFeedbackDefinitions } from '@companion-module/base'
import type ModuleInstance from './main.js'
import { MAX_CHANNEL } from './constants.js'
import { toDmxValue } from './artnet.js'
import { universeField, universeOption } from './actions.js'

export type FeedbacksSchema = {
	channel_value: {
		type: 'value'
		options: { universe: number; channel: number }
	}
	anim_playing: {
		type: 'boolean'
		options: { name: string }
	}
}

export function GetFeedbackDefinitions(self: ModuleInstance): CompanionFeedbackDefinitions<FeedbacksSchema> {
	return {
		channel_value: {
			name: 'Channel Value',
			description:
				'The value currently being sent for a channel. Store this in a local variable to show it on a button',
			type: 'value',
			options: [
				universeField,
				{
					type: 'number',
					label: `Channel (Range 1-${MAX_CHANNEL})`,
					id: 'channel',
					default: 1,
					min: 1,
					max: MAX_CHANNEL,
					step: 1,
					asInteger: true,
				},
			],
			callback: (feedback) => {
				const index = self.layout.index(universeOption(self, feedback.options.universe), feedback.options.channel - 1)
				const value = index === undefined ? undefined : self.data[index]
				// Report the value as it is sent
				return value === undefined ? null : toDmxValue(value)
			},
		},
		anim_playing: {
			name: 'Animation playing',
			description: 'Whether an animation or fade is running, optionally only for an animation with the given name',
			type: 'boolean',
			defaultStyle: {
				bgcolor: 0x00cc00,
				color: 0x000000,
			},
			options: [
				{
					type: 'textinput',
					label: 'Name (leave empty for any animation)',
					id: 'name',
					default: '',
					useVariables: true,
				},
			],
			callback: (feedback) => {
				const state = self.engine.state
				const name = String(feedback.options.name ?? '').trim()
				return state.playing && (name === '' || state.name === name)
			},
		},
	}
}
