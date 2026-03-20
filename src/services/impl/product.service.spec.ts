import {
	describe, it, expect, beforeEach,
	afterEach,
} from 'vitest';
import {mockDeep, type DeepMockProxy} from 'vitest-mock-extended';
import {type INotificationService} from '../notifications.port.js';
import {createDatabaseMock, cleanUp} from '../../utils/test-utils/database-tools.ts.js';
import {ProductService} from './product.service.js';
import {products, type Product} from '@/db/schema.js';
import {type Database} from '@/db/type.js';

describe('ProductService Tests', () => {
	let notificationServiceMock: DeepMockProxy<INotificationService>;
	let productService: ProductService;
	let databaseMock: Database;
	let databaseName: string;
	let closeDatabase: () => void;

	beforeEach(async () => {
		({databaseMock, databaseName, close: closeDatabase} = await createDatabaseMock());
		notificationServiceMock = mockDeep<INotificationService>();
		productService = new ProductService({
			ns: notificationServiceMock,
			db: databaseMock,
		});
	});

	afterEach(async () => {
		closeDatabase();
		await cleanUp(databaseName);
	});

	async function insertProduct(product: Product): Promise<Product> {
		await databaseMock.insert(products).values(product);
		return product;
	}

	async function getProduct(productId: number): Promise<Product | undefined> {
		return databaseMock.query.products.findFirst({
			where: (p, {eq}) => eq(p.id, productId),
		});
	}

	function createProduct(overrides: Partial<Product> = {}): Product {
		return {
			id: 1,
			leadTime: 15,
			available: 10,
			type: 'NORMAL',
			name: 'Test Product',
			expiryDate: null,
			seasonStartDate: null,
			seasonEndDate: null,
			...overrides,
		};
	}

	const DAY_MS = 24 * 60 * 60 * 1000;

	describe('NORMAL products', () => {
		it('should decrement stock when available > 0', async () => {
			const product = await insertProduct(createProduct({available: 10}));

			await productService.processProduct(product);

			const result = await getProduct(product.id);
			expect(result!.available).toBe(9);
			expect(notificationServiceMock.sendDelayNotification).not.toHaveBeenCalled();
		});

		it('should send delay notification when out of stock with leadTime > 0', async () => {
			const product = await insertProduct(createProduct({available: 0, leadTime: 15}));

			await productService.processProduct(product);

			const result = await getProduct(product.id);
			expect(result!.available).toBe(0);
			expect(notificationServiceMock.sendDelayNotification).toHaveBeenCalledWith(15, product.name);
		});

		it('should do nothing when out of stock with leadTime = 0', async () => {
			const product = await insertProduct(createProduct({available: 0, leadTime: 0}));

			await productService.processProduct(product);

			const result = await getProduct(product.id);
			expect(result!.available).toBe(0);
			expect(notificationServiceMock.sendDelayNotification).not.toHaveBeenCalled();
		});
	});

	describe('SEASONAL products', () => {
		it('should decrement stock when in season and available > 0', async () => {
			const product = await insertProduct(createProduct({
				type: 'SEASONAL',
				available: 10,
				seasonStartDate: new Date(Date.now() - (30 * DAY_MS)),
				seasonEndDate: new Date(Date.now() + (30 * DAY_MS)),
			}));

			await productService.processProduct(product);

			const result = await getProduct(product.id);
			expect(result!.available).toBe(9);
			expect(notificationServiceMock.sendOutOfStockNotification).not.toHaveBeenCalled();
		});

		it('should send out-of-stock notification when before season start', async () => {
			const product = await insertProduct(createProduct({
				type: 'SEASONAL',
				available: 10,
				seasonStartDate: new Date(Date.now() + (30 * DAY_MS)),
				seasonEndDate: new Date(Date.now() + (90 * DAY_MS)),
			}));

			await productService.processProduct(product);

			expect(notificationServiceMock.sendOutOfStockNotification).toHaveBeenCalledWith(product.name);
		});

		it('should set available to 0 and notify when resupply exceeds season end', async () => {
			const product = await insertProduct(createProduct({
				type: 'SEASONAL',
				available: 0,
				leadTime: 60,
				seasonStartDate: new Date(Date.now() - (30 * DAY_MS)),
				seasonEndDate: new Date(Date.now() + (10 * DAY_MS)),
			}));

			await productService.processProduct(product);

			const result = await getProduct(product.id);
			expect(result!.available).toBe(0);
			expect(notificationServiceMock.sendOutOfStockNotification).toHaveBeenCalledWith(product.name);
		});

		it('should send delay notification when in season, out of stock, and resupply within season', async () => {
			const product = await insertProduct(createProduct({
				type: 'SEASONAL',
				available: 0,
				leadTime: 5,
				seasonStartDate: new Date(Date.now() - (30 * DAY_MS)),
				seasonEndDate: new Date(Date.now() + (60 * DAY_MS)),
			}));

			await productService.processProduct(product);

			expect(notificationServiceMock.sendDelayNotification).toHaveBeenCalledWith(5, product.name);
			expect(notificationServiceMock.sendOutOfStockNotification).not.toHaveBeenCalled();
		});
	});

	describe('EXPIRABLE products', () => {
		it('should decrement stock when available and not expired', async () => {
			const product = await insertProduct(createProduct({
				type: 'EXPIRABLE',
				available: 10,
				expiryDate: new Date(Date.now() + (30 * DAY_MS)),
			}));

			await productService.processProduct(product);

			const result = await getProduct(product.id);
			expect(result!.available).toBe(9);
			expect(notificationServiceMock.sendExpirationNotification).not.toHaveBeenCalled();
		});

		it('should send expiration notification and set available to 0 when expired', async () => {
			const expiryDate = new Date(Date.now() - (2 * DAY_MS));
			const product = await insertProduct(createProduct({
				type: 'EXPIRABLE',
				available: 5,
				expiryDate,
			}));

			await productService.processProduct(product);

			const result = await getProduct(product.id);
			expect(result!.available).toBe(0);
			expect(notificationServiceMock.sendExpirationNotification).toHaveBeenCalledWith(product.name, expiryDate);
		});

		it('should send expiration notification when available is 0', async () => {
			const expiryDate = new Date(Date.now() + (30 * DAY_MS));
			const product = await insertProduct(createProduct({
				type: 'EXPIRABLE',
				available: 0,
				expiryDate,
			}));

			await productService.processProduct(product);

			const result = await getProduct(product.id);
			expect(result!.available).toBe(0);
			expect(notificationServiceMock.sendExpirationNotification).toHaveBeenCalledWith(product.name, expiryDate);
		});
	});
});
