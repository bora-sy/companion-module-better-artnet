import {
	FixupNumericOrVariablesValueToExpressions,
	type CompanionStaticUpgradeProps,
	type CompanionStaticUpgradeResult,
	type CompanionStaticUpgradeScript,
	type CompanionUpgradeContext,
	type ExpressionOrValue,
	type JsonValue,
} from '@companion-module/base'
import type { ModuleConfig } from './config.js'

type LegacyModuleConfig = ModuleConfig & {
	host_dd?: string
	/** The single universe, before a connection could send several */
	universe?: number
}

function upgradeCombineHostConfigs(
	_context: CompanionUpgradeContext<LegacyModuleConfig>,
	props: CompanionStaticUpgradeProps<LegacyModuleConfig, undefined>,
): CompanionStaticUpgradeResult<LegacyModuleConfig, undefined> {
	const res: CompanionStaticUpgradeResult<LegacyModuleConfig, undefined> = {
		updatedConfig: null,
		updatedActions: [],
		updatedFeedbacks: [],
	}

	if (props.config && props.config.host_dd) {
		props.config.host = props.config.host_dd
		delete props.config.host_dd

		res.updatedConfig = props.config
	}

	return res
}

/**
 * Convert a textinput value that may contain variables to a number or expression.
 * An empty value was previously treated as 0, so preserve that
 */
function fixupNumberValue(
	value: ExpressionOrValue<JsonValue | undefined> | undefined,
	emptyAsZero: boolean,
): ExpressionOrValue<JsonValue | undefined> | undefined {
	if (
		emptyAsZero &&
		value &&
		!value.isExpression &&
		(value.value == null || (typeof value.value === 'string' && value.value.trim() === ''))
	) {
		return { isExpression: false, value: 0 }
	}
	return FixupNumericOrVariablesValueToExpressions(value)
}

/**
 * Since Companion 4.3, users can provide every value as an expression.
 * This makes the 'by Custom Variable' actions redundant, so merge them into their number based equivalents,
 * and convert the fade time of 'Set Complex Value' to a number field
 */
function upgradeMergeVariableActions(
	_context: CompanionUpgradeContext<ModuleConfig>,
	props: CompanionStaticUpgradeProps<ModuleConfig, undefined>,
): CompanionStaticUpgradeResult<ModuleConfig, undefined> {
	const res: CompanionStaticUpgradeResult<ModuleConfig, undefined> = {
		updatedConfig: null,
		updatedActions: [],
		updatedFeedbacks: [],
	}

	const mergedActions: Record<string, string> = {
		set_customvariable: 'set',
		offset_customvariable: 'offset',
	}

	for (const action of props.actions) {
		const newActionId = mergedActions[action.actionId]
		if (newActionId) {
			action.actionId = newActionId
			// An empty channel did nothing before, and will still fail validation
			action.options.channel = fixupNumberValue(action.options.channel, false)
			action.options.value = fixupNumberValue(action.options.value, true)
			action.options.duration = fixupNumberValue(action.options.duration, true)
			res.updatedActions.push(action)
		} else if (action.actionId === 'set_complex') {
			action.options.duration = fixupNumberValue(action.options.duration, true)
			res.updatedActions.push(action)
		}
	}

	return res
}

/** The actions and feedbacks which gained a universe option */
const UNIVERSE_ACTIONS = new Set(['set', 'set_complex', 'set_consecutive', 'offset'])
const UNIVERSE_FEEDBACKS = new Set(['channel_value'])

/**
 * A connection can send several universes. Turn the single universe of the config into the list of universes,
 * and give the channel actions and feedbacks that universe, so they keep using it
 */
export function upgradeMultipleUniverses(
	_context: CompanionUpgradeContext<LegacyModuleConfig>,
	props: CompanionStaticUpgradeProps<LegacyModuleConfig, undefined>,
): CompanionStaticUpgradeResult<LegacyModuleConfig, undefined> {
	const res: CompanionStaticUpgradeResult<LegacyModuleConfig, undefined> = {
		updatedConfig: null,
		updatedActions: [],
		updatedFeedbacks: [],
	}

	const oldUniverse = Number(props.config?.universe)
	const universe = Number.isInteger(oldUniverse) && oldUniverse >= 0 ? oldUniverse : 0

	if (props.config && props.config.universes === undefined) {
		props.config.universes = String(universe)
		delete props.config.universe
		res.updatedConfig = props.config
	}

	for (const action of props.actions) {
		if (UNIVERSE_ACTIONS.has(action.actionId) && action.options.universe === undefined) {
			action.options.universe = { isExpression: false, value: universe }
			res.updatedActions.push(action)
		}
	}

	for (const feedback of props.feedbacks) {
		if (UNIVERSE_FEEDBACKS.has(feedback.feedbackId) && feedback.options.universe === undefined) {
			feedback.options.universe = { isExpression: false, value: universe }
			res.updatedFeedbacks.push(feedback)
		}
	}

	return res
}

export const UpgradeScripts: CompanionStaticUpgradeScript<ModuleConfig>[] = [
	upgradeCombineHostConfigs,
	upgradeMergeVariableActions,
	upgradeMultipleUniverses,
]
