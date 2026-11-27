import { InstanceBase, InstanceStatus, type SomeCompanionConfigField } from '@companion-module/base'
import { ArtNetClient, parseHostList } from './artnet.js'
import { UpgradeScripts } from './upgrades.js'
import { Engine } from './engine.js'
import { MAX_CHANNEL, TIMER_SLOW_DEFAULT, TIMER_FAST_DEFAULT } from './constants.js'
import { GetActionDefinitions, type ActionsSchema } from './actions.js'
import { GetConfigFields, type ModuleConfig } from './config.js'
import { GetFeedbackDefinitions, type FeedbacksSchema } from './feedbacks.js'
import { GetStateVariables, GetVariableDefinitions, type VariablesSchema } from './variables.js'
import { parseChannelValues } from './animation.js'

export type ModuleSchema = {
	config: ModuleConfig
	secrets: undefined
	actions: ActionsSchema
	feedbacks: FeedbacksSchema
	variables: VariablesSchema
}

export { UpgradeScripts }

export default class ModuleInstance extends InstanceBase<ModuleSchema> {
	config!: ModuleConfig // Setup in init()

	readonly data: number[] = new Array<number>(MAX_CHANNEL).fill(0)
	engine!: Engine // Setup in init()

	#client: ArtNetClient | undefined

	constructor(internal: unknown) {
		super(internal)
	}

	async init(config: ModuleConfig): Promise<void> {
		this.config = config

		this.engine = new Engine(this.data, {
			tickMs: this.#tickMs(),
			keepaliveMs: this.#keepaliveMs(),
			onSend: (changed) => {
				this.doSend()
				if (changed) this.checkFeedbacks('channel_value')
			},
			onStateChange: (state) => {
				this.setVariableValues(GetStateVariables(state))
				this.checkFeedbacks('anim_playing')
			},
		})
		this.engine.start()

		this.setActionDefinitions(GetActionDefinitions(this))
		this.setFeedbackDefinitions(GetFeedbackDefinitions(this))
		this.setVariableDefinitions(GetVariableDefinitions())
		this.setVariableValues({ ...GetStateVariables(this.engine.state), last_error: '' })

		await this.configUpdated(config)
	}

	#tickMs(): number {
		return this.config.timer_fast || TIMER_FAST_DEFAULT
	}

	#keepaliveMs(): number {
		return this.config.timer_slow || TIMER_SLOW_DEFAULT
	}

	async configUpdated(config: ModuleConfig): Promise<void> {
		this.config = config

		this.engine.setTiming(this.#tickMs(), this.#keepaliveMs())

		// Report a bad panic state now, rather than only when it is needed
		const panic = parseChannelValues(this.config.panic_state ?? '')
		if (!panic.ok) this.reportError(`Invalid panic state in the connection config: ${panic.error}`)

		// Close current client
		if (this.#client !== undefined) {
			this.#client.close()
			this.#client = undefined
		}

		if (this.config.host) {
			const extra = parseHostList(this.config.extra_hosts ?? '')
			const hosts = [this.config.host, ...extra.hosts]
			const warning = extra.invalid.length ? `Ignored, not an IP address: ${extra.invalid.join(', ')}` : null
			if (warning) this.log('warn', warning)

			// The current error of each target (or of the socket), so that a failing target is
			// reported once, and the status only recovers when every target sends again
			const errors = new Map<string, string>()
			const showStatus = () => {
				if (errors.size) {
					const text = [...errors].map(([host, message]) => `${host}: ${message}`).join('; ')
					this.updateStatus(InstanceStatus.ConnectionFailure, text)
				} else if (warning) {
					this.updateStatus(InstanceStatus.UnknownWarning, warning)
				} else {
					this.updateStatus(InstanceStatus.Ok)
				}
			}

			this.#client = new ArtNetClient(hosts, this.config.universe || 0, (host, err) => {
				const key = host ?? 'socket'
				if (err) {
					// Avoid flooding the log with the same error on every send
					if (errors.get(key) !== err.message) {
						errors.set(key, err.message)
						this.log('error', `Network error (${key}): ${err.message}`)
						showStatus()
					}
				} else if (errors.delete(key)) {
					// Sending to this target has recovered
					this.log('info', `Network error cleared (${key})`)
					showStatus()
				}
			})

			showStatus()
		} else {
			this.updateStatus(InstanceStatus.BadConfig, 'Missing host')
		}
	}

	// When module gets deleted
	async destroy(): Promise<void> {
		this.engine.destroy()

		if (this.#client) {
			this.#client.close()
			this.#client = undefined
		}
	}

	/**
	 * Log an animation error and show it in the last_error variable
	 */
	reportError(message: string): void {
		this.log('error', message)
		this.setVariableValues({ last_error: message })
	}

	clearError(): void {
		this.setVariableValues({ last_error: '' })
	}

	doSend(): void {
		if (this.#client) {
			this.#client.send(this.data)
		}
	}

	// Return config fields for web config
	getConfigFields(): SomeCompanionConfigField[] {
		return GetConfigFields()
	}
}
