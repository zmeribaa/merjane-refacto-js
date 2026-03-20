import {
	describe, it, expect, beforeEach,
	afterEach,
} from 'vitest';
import {type FastifyInstance} from 'fastify';
import supertest from 'supertest';
import {eq} from 'drizzle-orm';
import {type DeepMockProxy, mockDeep} from 'vitest-mock-extended';
import {asValue} from 'awilix';
import {type INotificationService} from '@/services/notifications.port.js';
import {
	type ProductInsert,
	products,
	orders,
	ordersToProducts,
} from '@/db/schema.js';
import {type Database} from '@/db/type.js';
import {buildFastify} from '@/fastify.js';

const DAY_MS = 24 * 60 * 60 * 1000;

describe('MyController Integration Tests', () => {
	let fastify: FastifyInstance;
	let database: Database;
	let notificationServiceMock: DeepMockProxy<INotificationService>;

	beforeEach(async () => {
		notificationServiceMock = mockDeep<INotificationService>();

		fastify = await buildFastify();
		fastify.diContainer.register({
			ns: asValue(notificationServiceMock as INotificationService),
		});
		await fastify.ready();
		database = fastify.database;
	});
	afterEach(async () => {
		await fastify.close();
	});

	function createOrder(productList: ProductInsert[]): number {
		return database.transaction(tx => {
			const insertedProducts = tx.insert(products).values(productList).returning({productId: products.id}).all();
			const order = tx.insert(orders).values([{}]).returning({orderId: orders.id}).get();
			tx.insert(ordersToProducts).values(insertedProducts.map(p => ({orderId: order!.orderId, productId: p.productId}))).run();
			return order!.orderId;
		});
	}

	it('should process order and return orderId', async () => {
		const client = supertest(fastify.server);
		const orderId = createOrder(createAllProducts());

		await client.post(`/orders/${orderId}/processOrder`).expect(200).expect('Content-Type', /application\/json/);

		const resultOrder = await database.query.orders.findFirst({where: eq(orders.id, orderId)});
		expect(resultOrder!.id).toBe(orderId);
	});

	it('should decrement stock for normal product with available > 0', async () => {
		const client = supertest(fastify.server);
		const orderId = createOrder([
			{leadTime: 15, available: 30, type: 'NORMAL', name: 'USB Cable'},
		]);

		await client.post(`/orders/${orderId}/processOrder`).expect(200);

		const result = await database.query.products.findFirst({where: eq(products.id, 1)});
		expect(result!.available).toBe(29);
		expect(notificationServiceMock.sendDelayNotification).not.toHaveBeenCalled();
	});

	it('should send delay notification for normal product out of stock', async () => {
		const client = supertest(fastify.server);
		const orderId = createOrder([
			{leadTime: 10, available: 0, type: 'NORMAL', name: 'USB Dongle'},
		]);

		await client.post(`/orders/${orderId}/processOrder`).expect(200);

		expect(notificationServiceMock.sendDelayNotification).toHaveBeenCalledWith(10, 'USB Dongle');
	});

	it('should decrement stock for seasonal product in season', async () => {
		const client = supertest(fastify.server);
		const orderId = createOrder([
			{
				leadTime: 15, available: 30, type: 'SEASONAL', name: 'Watermelon',
				seasonStartDate: new Date(Date.now() - (2 * DAY_MS)),
				seasonEndDate: new Date(Date.now() + (58 * DAY_MS)),
			},
		]);

		await client.post(`/orders/${orderId}/processOrder`).expect(200);

		const result = await database.query.products.findFirst({where: eq(products.id, 1)});
		expect(result!.available).toBe(29);
	});

	it('should send out-of-stock notification for seasonal product before season', async () => {
		const client = supertest(fastify.server);
		const orderId = createOrder([
			{
				leadTime: 15, available: 30, type: 'SEASONAL', name: 'Grapes',
				seasonStartDate: new Date(Date.now() + (180 * DAY_MS)),
				seasonEndDate: new Date(Date.now() + (240 * DAY_MS)),
			},
		]);

		await client.post(`/orders/${orderId}/processOrder`).expect(200);

		expect(notificationServiceMock.sendOutOfStockNotification).toHaveBeenCalledWith('Grapes');
	});

	it('should decrement stock for expirable product not expired', async () => {
		const client = supertest(fastify.server);
		const orderId = createOrder([
			{
				leadTime: 15, available: 30, type: 'EXPIRABLE', name: 'Butter',
				expiryDate: new Date(Date.now() + (26 * DAY_MS)),
			},
		]);

		await client.post(`/orders/${orderId}/processOrder`).expect(200);

		const result = await database.query.products.findFirst({where: eq(products.id, 1)});
		expect(result!.available).toBe(29);
		expect(notificationServiceMock.sendExpirationNotification).not.toHaveBeenCalled();
	});

	it('should send expiration notification for expired product', async () => {
		const client = supertest(fastify.server);
		const expiryDate = new Date(Date.now() - (2 * DAY_MS));
		const orderId = createOrder([
			{
				leadTime: 90, available: 6, type: 'EXPIRABLE', name: 'Milk',
				expiryDate,
			},
		]);

		await client.post(`/orders/${orderId}/processOrder`).expect(200);

		const result = await database.query.products.findFirst({where: eq(products.id, 1)});
		expect(result!.available).toBe(0);
		expect(notificationServiceMock.sendExpirationNotification).toHaveBeenCalledWith('Milk', expiryDate);
	});

	function createAllProducts(): ProductInsert[] {
		return [
			{
				leadTime: 15, available: 30, type: 'NORMAL', name: 'USB Cable',
			},
			{
				leadTime: 10, available: 0, type: 'NORMAL', name: 'USB Dongle',
			},
			{
				leadTime: 15, available: 30, type: 'EXPIRABLE', name: 'Butter', expiryDate: new Date(Date.now() + (26 * DAY_MS)),
			},
			{
				leadTime: 90, available: 6, type: 'EXPIRABLE', name: 'Milk', expiryDate: new Date(Date.now() - (2 * DAY_MS)),
			},
			{
				leadTime: 15, available: 30, type: 'SEASONAL', name: 'Watermelon', seasonStartDate: new Date(Date.now() - (2 * DAY_MS)), seasonEndDate: new Date(Date.now() + (58 * DAY_MS)),
			},
			{
				leadTime: 15, available: 30, type: 'SEASONAL', name: 'Grapes', seasonStartDate: new Date(Date.now() + (180 * DAY_MS)), seasonEndDate: new Date(Date.now() + (240 * DAY_MS)),
			},
		];
	}
});
