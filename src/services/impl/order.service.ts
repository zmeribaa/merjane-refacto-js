import {type Cradle} from '@fastify/awilix';
import {eq} from 'drizzle-orm';
import {type ProductService} from './product.service.js';
import {orders} from '@/db/schema.js';
import {type Database} from '@/db/type.js';

export class OrderService {
	private readonly db: Database;
	private readonly productService: ProductService;

	public constructor({db, ps}: Pick<Cradle, 'db' | 'ps'>) {
		this.db = db;
		this.productService = ps;
	}

	public async processOrder(orderId: number): Promise<number> {
		const order = await this.db.query.orders.findFirst({
			where: eq(orders.id, orderId),
			with: {
				products: {
					columns: {},
					with: {
						product: true,
					},
				},
			},
		});

		if (!order) {
			throw new Error(`Order ${orderId} not found`);
		}

		for (const {product} of order.products) {
			await this.productService.processProduct(product); // eslint-disable-line no-await-in-loop
		}

		return order.id;
	}
}
