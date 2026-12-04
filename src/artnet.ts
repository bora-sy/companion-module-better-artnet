import dgram from 'node:dgram'
import { isIPv4 } from 'node:net'

export const ARTNET_PORT = 6454 // 0x1936
const ARTNET_ID = Buffer.from('Art-Net\0', 'ascii')
const OP_DMX = 0x5000 // ArtDmx (aka OpOutput)
const PROTOCOL_VERSION = 14

const DMX_HEADER_LENGTH = 18
const DMX_MAX_CHANNELS = 512

/**
 * Convert a value to the dmx value that will be sent for it
 */
export function toDmxValue(value: unknown): number {
	const num = Math.round(Number(value) || 0)
	return Math.max(0, Math.min(255, num))
}

/**
 * Parse a list of IPv4 addresses, separated by commas, semicolons or spaces
 * @returns the valid addresses without repeats, and the entries which are not an IPv4 address
 */
export function parseHostList(text: string): { hosts: string[]; invalid: string[] } {
	const hosts: string[] = []
	const invalid: string[] = []
	for (const part of text.split(/[\s,;]+/)) {
		if (part === '') continue
		if (!isIPv4(part)) invalid.push(part)
		else if (!hosts.includes(part)) hosts.push(part)
	}
	return { hosts, invalid }
}

/**
 * Called with an error when something fails, or null after each successful send.
 * `host` is the target the send was for, or null for an error of the socket itself
 */
export type ArtNetStatusCallback = (host: string | null, err: Error | null) => void

/**
 * A minimal Art-Net transmitter, sending ArtDmx packets for one or more universes to one or more addresses.
 * Each frame is built once and sent to every address from the same socket. A node ignores the universes
 * it does not output, so every universe can go to every address.
 *
 * A target address can be either:
 *  - a unicast address of a node (the preferred mode since Art-Net II)
 *  - a broadcast address, such as 2.255.255.255, 10.255.255.255, a directed subnet broadcast (eg 192.168.1.255)
 *    or 255.255.255.255 (the Art-Net I style of transmission)
 */
export class ArtNetClient {
	readonly #hosts: readonly string[]
	readonly #port: number
	readonly #socket: dgram.Socket
	/** The last sequence number of each universe */
	readonly #sequences = new Map<number, number>()
	readonly #onStatus: ArtNetStatusCallback | undefined

	/**
	 * @param hosts Target ip addresses (unicast or broadcast), eg the lights and a visualiser
	 * @param onStatus See ArtNetStatusCallback
	 * @param port
	 */
	constructor(hosts: readonly string[], onStatus?: ArtNetStatusCallback, port = ARTNET_PORT) {
		this.#hosts = [...new Set(hosts)]
		this.#port = port
		this.#onStatus = onStatus

		this.#socket = dgram.createSocket('udp4')
		this.#socket.on('error', (err) => this.#reportError(null, err))

		// Bind to an ephemeral port, so that we can enable broadcast before the first send
		this.#socket.bind(0, () => {
			try {
				this.#socket.setBroadcast(true)
			} catch (e) {
				this.#reportError(null, e instanceof Error ? e : new Error(String(e)))
			}
		})
	}

	#reportError(host: string | null, err: Error): void {
		if (this.#onStatus) this.#onStatus(host, err)
	}

	/**
	 * Build an ArtDmx packet
	 * @param universe 15bit Port-Address (Net + Sub-Net + Universe)
	 * @param data channel values
	 */
	buildDmxPacket(universe: number, data: ArrayLike<number>): Buffer {
		// Length must be even, and in the range 2-512
		let length = Math.min(data.length, DMX_MAX_CHANNELS)
		if (length % 2 === 1) length++
		if (length < 2) length = 2

		// 0 means sequencing is disabled, so cycle through 1-255. Each universe has its own sequence
		universe &= 0x7fff
		const sequence = ((this.#sequences.get(universe) ?? 0) % 255) + 1
		this.#sequences.set(universe, sequence)

		const buf = Buffer.alloc(DMX_HEADER_LENGTH + length)
		ARTNET_ID.copy(buf, 0)
		buf.writeUInt16LE(OP_DMX, 8)
		buf.writeUInt16BE(PROTOCOL_VERSION, 10)
		buf.writeUInt8(sequence, 12)
		buf.writeUInt8(0, 13) // Physical: informational only
		buf.writeUInt16LE(universe, 14) // SubUni (low byte), then Net (high 7 bits)
		buf.writeUInt16BE(length, 16)

		const count = Math.min(data.length, length)
		for (let i = 0; i < count; i++) {
			buf[DMX_HEADER_LENGTH + i] = toDmxValue(data[i])
		}

		return buf
	}

	/**
	 * Send a frame of dmx data for a universe to every target
	 * @param universe 15bit Port-Address (Net + Sub-Net + Universe)
	 * @param data channel values
	 */
	send(universe: number, data: ArrayLike<number>): void {
		const buf = this.buildDmxPacket(universe, data)
		for (const host of this.#hosts) {
			this.#socket.send(buf, this.#port, host, (err) => {
				if (this.#onStatus) this.#onStatus(host, err || null)
			})
		}
	}

	close(): void {
		try {
			this.#socket.close()
		} catch (_e) {
			// Ignore
		}
	}
}
