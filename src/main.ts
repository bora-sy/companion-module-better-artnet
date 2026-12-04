import { InstanceBase, InstanceStatus, type SomeCompanionConfigField } from '@companion-module/base'
import { ArtNetClient, parseHostList } from './artnet.js'
import { UpgradeScripts } from './upgrades.js'
import { Engine } from './engine.js'
import { MAX_CHANNEL, TIMER_SLOW_DEFAULT, TIMER_FAST_DEFAULT } from './constants.js'
import { GetActionDefinitions, type ActionsSchema } from './actions.js'
import { GetConfigFields, type ModuleConfig } from './config.js'
import { GetFeedbackDefinitions, type FeedbacksSchema } from './feedbacks.js'
import { GetStateVariables, GetVariableDefinitions, type VariablesSchema } from './variables.js'
import { parseChannelValues, resolveValues } from './animation.js'
import { parseUniverseList, UniverseLayout } from './universes.js'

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

	/** The universes that are sent, and where each one is in the channel data */
	layout = new UniverseLayout([0])
	/** The channel data of every universe, one after the other. See layout */
	readonly data: number[] = new Array<number>(this.layout.size).fill(0)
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

	/**
	 * Change the universes that are sent. Running fades stop, and each universe that is still sent keeps its values
	 */
	#setLayout(layout: UniverseLayout): void {
		if (layout.equals(this.layout)) return

		this.engine.freeze()
		const next = UniverseLayout.remap(this.data, this.layout, layout)
		// Change the array in place, as the engine holds it
		this.data.length = next.length
		for (let i = 0; i < next.length; i++) this.data[i] = next[i]
		this.layout = layout
		this.checkFeedbacks('channel_value')
	}

	async configUpdated(config: ModuleConfig): Promise<void> {
		this.config = config

		this.engine.setTiming(this.#tickMs(), this.#keepaliveMs())

		const warnings: string[] = []

		const universes = parseUniverseList(String(this.config.universes ?? '0'))
		if (universes.invalid.length) warnings.push(`Ignored, not a universe: ${universes.invalid.join(', ')}`)
		const badUniverses = universes.universes.length === 0
		this.#setLayout(new UniverseLayout(badUniverses ? [0] : universes.universes))

		// Report a bad panic state now, rather than only when it is needed
		const parsedPanic = parseChannelValues(this.config.panic_state ?? '')
		const panic = parsedPanic.ok ? resolveValues(parsedPanic.value, this.layout) : parsedPanic
		if (!panic.ok) this.reportError(`Invalid panic state in the connection config: ${panic.error}`)

		// Close current client
		if (this.#client !== undefined) {
			this.#client.close()
			this.#client = undefined
		}

		if (badUniverses) {
			this.updateStatus(InstanceStatus.BadConfig, 'No valid universe')
		} else if (this.config.host) {
			const extra = parseHostList(this.config.extra_hosts ?? '')
			const hosts = [this.config.host, ...extra.hosts]
			if (extra.invalid.length) warnings.push(`Ignored, not an IP address: ${extra.invalid.join(', ')}`)
			const warning = warnings.length ? warnings.join('; ') : null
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

			this.#client = new ArtNetClient(hosts, (host, err) => {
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

	/** Send every universe */
	doSend(): void {
		const client = this.#client
		if (!client) return
		this.layout.universes.forEach((universe, slot) => {
			const start = slot * MAX_CHANNEL
			client.send(universe, this.data.slice(start, start + MAX_CHANNEL))
		})
	}

	// Return config fields for web config
	getConfigFields(): SomeCompanionConfigField[] {
		return GetConfigFields()
	}
}
