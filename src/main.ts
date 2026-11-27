import { InstanceBase, InstanceStatus, type SomeCompanionConfigField } from '@companion-module/base'
import { ArtNetClient } from './artnet.js'
import { UpgradeScripts } from './upgrades.js'
import { Engine } from './engine.js'
import { MAX_CHANNEL, TIMER_SLOW_DEFAULT, TIMER_FAST_DEFAULT } from './constants.js'
import { GetActionDefinitions, type ActionsSchema } from './actions.js'
import { GetConfigFields, type ModuleConfig } from './config.js'
import { GetFeedbackDefinitions, type FeedbacksSchema } from './feedbacks.js'

export type ModuleSchema = {
	config: ModuleConfig
	secrets: undefined
	actions: ActionsSchema
	feedbacks: FeedbacksSchema
	variables: Record<string, never>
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
		})
		this.engine.start()

		this.setActionDefinitions(GetActionDefinitions(this))
		this.setFeedbackDefinitions(GetFeedbackDefinitions(this))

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

		// Close current client
		if (this.#client !== undefined) {
			this.#client.close()
			this.#client = undefined
		}

		if (this.config.host) {
			let lastError: string | null = null
			this.#client = new ArtNetClient(this.config.host, this.config.universe || 0, (err) => {
				if (err) {
					// Avoid flooding the log with the same error on every send
					if (lastError !== err.message) {
						lastError = err.message
						this.log('error', `Network error: ${err.message}`)
						this.updateStatus(InstanceStatus.ConnectionFailure, err.message)
					}
				} else if (lastError !== null) {
					// Sending has recovered
					lastError = null
					this.log('info', 'Network error cleared')
					this.updateStatus(InstanceStatus.Ok)
				}
			})

			this.updateStatus(InstanceStatus.Ok)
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
