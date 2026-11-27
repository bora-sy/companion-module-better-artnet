import type { CompanionVariableDefinitions } from '@companion-module/base'
import type { EngineState } from './engine.js'

export type VariablesSchema = {
	/** `idle` or `playing` */
	anim_state: string
	anim_name: string
	/** 0-based index of the current step */
	anim_step: number
	last_error: string
}

export function GetVariableDefinitions(): CompanionVariableDefinitions<VariablesSchema> {
	return {
		anim_state: { name: 'Animation state (idle or playing)' },
		anim_name: { name: 'Name of the current or last animation' },
		anim_step: { name: 'Current step of the animation (starting from 0)' },
		last_error: { name: 'Last animation error' },
	}
}

export function GetStateVariables(state: EngineState): Omit<VariablesSchema, 'last_error'> {
	return {
		anim_state: state.playing ? 'playing' : 'idle',
		anim_name: state.name,
		anim_step: state.step,
	}
}
