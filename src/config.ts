import { Regex, type SomeCompanionConfigField } from '@companion-module/base'
import { MAX_UNIVERSE, TIMER_SLOW_DEFAULT, TIMER_FAST_DEFAULT } from './constants.js'

export type ModuleConfig = {
	host: string
	/** More receivers that get the same packets, separated by commas */
	extra_hosts?: string
	universe: number
	timer_slow: number
	timer_fast: number
	panic_state: string
}

export function GetConfigFields(): SomeCompanionConfigField[] {
	return [
		{
			type: 'static-text',
			id: 'info',
			width: 12,
			label: 'Information',
			value:
				'This module will transmit ArtNet packets to the ip and universe you specify below. If you need more universes, add multiple artnet instances. The Receiver IP can be the address of a single node (unicast, recommended), or a broadcast address such as 2.255.255.255, 10.255.255.255 or your subnet broadcast address (eg 192.168.1.255).',
		},
		{
			type: 'textinput',
			id: 'host',
			label: 'Receiver IP',
			width: 6,
			default: '',
			regex: Regex.IP,
		},
		{
			type: 'number',
			id: 'universe',
			label: `Universe number (0-${MAX_UNIVERSE})`,
			width: 6,
			default: 0,
			min: 0,
			max: MAX_UNIVERSE,
			step: 1,
		},
		{
			type: 'textinput',
			id: 'extra_hosts',
			label: 'Also send to (optional)',
			tooltip:
				'More IP addresses that get exactly the same packets, separated by commas. Each frame is built once and sent to every address',
			description:
				'eg 127.0.0.1 for a visualiser on this computer (such as the FTC Auto DMX simulator), while the lights keep the Receiver IP',
			width: 12,
			default: '',
		},
		{
			type: 'number',
			id: 'timer_slow',
			label: `Keepalive interval when nothing is changing (ms)`,
			width: 6,
			default: TIMER_SLOW_DEFAULT,
			min: 10,
			max: Number.MAX_SAFE_INTEGER,
			step: 1,
		},
		{
			type: 'number',
			id: 'timer_fast',
			label: `Animation tick interval (ms, 25 = 40fps)`,
			width: 6,
			default: TIMER_FAST_DEFAULT,
			min: 5,
			max: Number.MAX_SAFE_INTEGER,
			step: 1,
		},
		{
			type: 'textinput',
			id: 'panic_state',
			label: 'Panic state (JSON of channel to value)',
			tooltip: 'Applied instantly by the "Panic" action. Channels which are not listed keep their current value',
			description: 'eg {"1": 255, "2": 255, "3": 255} for full white on the first fixture',
			width: 12,
			default: '{}',
		},
	]
}
