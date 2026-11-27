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
			3,
			(host, err) => statuses.push([host, err]),
			receiver.port,
		)
		cleanup.push(() => client.close())

		client.send([1, 2, 3, 4])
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
