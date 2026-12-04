import dgram from 'node:dgram'
import { afterEach, describe, expect, it } from 'vitest'
import { ArtNetClient, parseHostList } from '../artnet.js'

describe('parseHostList', () => {
	it('splits on commas, semicolons and spaces', () => {
		expect(parseHostList('127.0.0.1, 10.0.0.5;192.168.1.255  2.255.255.255')).toEqual({
			hosts: ['127.0.0.1', '10.0.0.5', '192.168.1.255', '2.255.255.255'],
			invalid: [],
		})
	})

	it('drops repeats and reports what is not an IPv4 address', () => {
		expect(parseHostList('127.0.0.1,127.0.0.1, localhost, 300.1.1.1, ,')).toEqual({
			hosts: ['127.0.0.1'],
			invalid: ['localhost', '300.1.1.1'],
		})
	})

	it('is empty for an empty field', () => {
		expect(parseHostList('')).toEqual({ hosts: [], invalid: [] })
		expect(parseHostList('  ')).toEqual({ hosts: [], invalid: [] })
	})
})

describe('ArtNetClient with several targets', () => {
	const cleanup: Array<() => void> = []
	afterEach(() => {
		for (const fn of cleanup.splice(0)) fn()
	})

	async function listen(): Promise<{ port: number; packets: Buffer[] }> {
		const socket = dgram.createSocket('udp4')
		const packets: Buffer[] = []
		socket.on('message', (data) => packets.push(data))
		await new Promise<void>((resolve) => socket.bind(0, '0.0.0.0', () => resolve()))
		cleanup.push(() => socket.close())
		return { port: socket.address().port, packets }
	}

	it('sends the same packet to every target', async () => {
		const receiver = await listen()
		const statuses: Array<[string | null, Error | null]> = []
		const client = new ArtNetClient(
			['127.0.0.1', '127.0.0.2', '127.0.0.1'],
			(host, err) => statuses.push([host, err]),
			receiver.port,
		)
		cleanup.push(() => client.close())

		client.send(3, [1, 2, 3, 4])
		await expect.poll(() => receiver.packets.length).toBe(2)

		const [a, b] = receiver.packets
		expect(a.equals(b)).toBe(true)
		expect(a[14]).toBe(3) // universe
		expect([...a.subarray(18, 22)]).toEqual([1, 2, 3, 4])
		await expect.poll(() => statuses.length).toBe(2)
		expect(statuses.map(([host]) => host).sort()).toEqual(['127.0.0.1', '127.0.0.2'])
		expect(statuses.every(([, err]) => err === null)).toBe(true)
	})
})

describe('ArtNetClient with several universes', () => {
	it('writes the universe of each packet, with a sequence for each universe', () => {
		const client = new ArtNetClient([])
		try {
			const a1 = client.buildDmxPacket(0, [1])
			const b1 = client.buildDmxPacket(0x1234, [2])
			const a2 = client.buildDmxPacket(0, [3])
			expect([a1.readUInt16LE(14), b1.readUInt16LE(14), a2.readUInt16LE(14)]).toEqual([0, 0x1234, 0])
			expect([a1[12], b1[12], a2[12]]).toEqual([1, 1, 2])
			expect([a1[18], b1[18], a2[18]]).toEqual([1, 2, 3])
		} finally {
			client.close()
		}
	})
})
